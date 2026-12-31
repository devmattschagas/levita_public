// O Tauri recria o projeto Gradle no CI. Aplicar a integração após android init.
import { readdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
const src = "src-tauri/gen/android/app/src/main";
const mainFile = readdirSync(src, { recursive: true }).find(file => file.endsWith("/MainActivity.kt"));
if (!mainFile) throw Error("MainActivity não encontrada");
const pkg = src + "/" + mainFile.slice(0, mainFile.lastIndexOf("/"));
const activity = pkg + "/MainActivity.kt";
const manifest = src + "/AndroidManifest.xml";
const main = readFileSync(activity, "utf8").replace(/:\s*TauriActivity\s*\(/, ": LevitaActivity(");
if (!main.includes(": LevitaActivity(")) throw Error("MainActivity incompatível");
copyFileSync("src-tauri/android/LevitaActivity.kt", pkg + "/LevitaActivity.kt");
writeFileSync(activity, main);
let xml = readFileSync(manifest, "utf8");
let manifestChanged = false;
if (!xml.includes("android.permission.CAMERA")) {
  xml = xml.replace("<application", `<uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <application`);
  manifestChanged = true;
}
const activityTag = /<activity(?=\s|\/?>)[^>]*>/;
if (!activityTag.test(xml)) throw Error("Tag <activity> não encontrada no AndroidManifest.xml");
const nextXml = xml.replace(activityTag, (tag) => {
  if (/android:windowSoftInputMode\s*=\s*"[^"]*"/.test(tag)) {
    return tag.replace(/android:windowSoftInputMode\s*=\s*"[^"]*"/, 'android:windowSoftInputMode="adjustNothing"');
  }
  return tag.replace(/\s*(\/?>)$/, '\n            android:windowSoftInputMode="adjustNothing"$1');
});
if (nextXml !== xml) {
  xml = nextXml;
  manifestChanged = true;
}
if (manifestChanged) writeFileSync(manifest, xml);

// O AAPT2 ignora pastas iniciadas por "_" (como louvores/_media/) por padrão.
const gradlePath = "src-tauri/gen/android/app/build.gradle.kts";
const ignorePattern = "!.svn:!.git:!.ds_store:!*.scc:.*:!CVS:!thumbs.db:!picasa.ini:!*~";
let gradle = readFileSync(gradlePath, "utf8");
const androidBlock = /\bandroid\s*\{/;
if (!androidBlock.test(gradle)) throw Error("Bloco android { } não encontrado em build.gradle.kts");
if (/ignoreAssetsPattern\s*=/.test(gradle)) {
  const nextGradle = gradle.replace(/ignoreAssetsPattern\s*=\s*"[^"]*"/, `ignoreAssetsPattern = "${ignorePattern}"`);
  if (nextGradle !== gradle) writeFileSync(gradlePath, nextGradle);
} else if (/\bandroidResources\s*\{/.test(gradle)) {
  const nextGradle = gradle.replace(/\bandroidResources\s*\{/, `androidResources {\n        ignoreAssetsPattern = "${ignorePattern}"`);
  writeFileSync(gradlePath, nextGradle);
} else {
  const nextGradle = gradle.replace(androidBlock, `android {\n    androidResources {\n        ignoreAssetsPattern = "${ignorePattern}"\n    }`);
  writeFileSync(gradlePath, nextGradle);
}

// Garante fundo branco limpo no ícone adaptativo do Android (evita bordas coloridas aleatórias).
const bgPath = `${src}/res/values/ic_launcher_background.xml`;
try {
  const bg = readFileSync(bgPath, "utf8");
  const nextBg = bg.replace(/(<color\s+name="ic_launcher_background">)[^<]+(<\/color>)/, "$1#FFFFFF$2");
  if (nextBg !== bg) writeFileSync(bgPath, nextBg);
} catch {
  writeFileSync(bgPath, `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#FFFFFF</color>\n</resources>\n`);
}
