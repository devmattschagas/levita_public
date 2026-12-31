//! Pasta de dados do Levita e operações de arquivo usadas pelo motor JS.
//!
//! A interface (`ui/`) vem embutida no executável e é somente leitura.
//! Os dados (`louvores/`, `templates/`, `biblia/`, ...) ficam numa pasta
//! gravável do usuário. Na primeira execução ela é preenchida com os dados que
//! acompanham o instalador (e, no Windows, com os dados do Levita antigo, se
//! ele estiver instalado).
//!
//! Disciplina NASA Power of Ten:
//! - Sem recursão ilimitada (cópia iterativa com limite de profundidade e arquivos).
//! - Sem `.unwrap()` em caminhos de runtime.
//! - Contenção estrita de caminhos (bloqueia traversal, bytes nulos, symlinks e exclusão de raízes).

use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{self, Read, Write};
use std::ops::Bound;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_fs::FsExt;

/// Raízes acessíveis ao motor (mesmos nomes do servidor de desenvolvimento).
pub const RAIZES: &[&str] = &[
    "louvores",
    "templates",
    "personalizado",
    "videos",
    "acessibilidade",
    "locales",
    "biblia",
    "config",
    "ui",
];

/// Pastas de dados copiadas para a pasta do usuário na primeira execução.
const PASTAS_SEMENTE: &[&str] = &[
    "louvores",
    "templates",
    "personalizado",
    "videos",
    "acessibilidade",
    "locales",
    "biblia",
];

const MARCA_SEMENTE: &str = "config/.levita-dados-instalados";
// Sufixo "-r2" cura instalações antigas que gravaram a marca com arquivos ausentes (ex.: _media no Android).
const VERSAO_SEMENTE: &str = concat!(env!("CARGO_PKG_VERSION"), "-r2");
const MAX_LOGS_FALHA_SEMENTE: usize = 10;
const MAX_PROFUNDIDADE_CAMINHO: usize = 32;
const LIMITE_ESCRITA_BYTES: usize = 256 * 1024 * 1024;
const MAX_ENTRADAS_LISTA: usize = 100_000;
const MAX_PASTAS_CACHE: usize = 4096;
const LOTE_PROGRESSO_SEMENTE: usize = 16;
const MAX_BYTES_MARCA: u64 = 64;
#[cfg(windows)]
const MAX_PROFUNDIDADE_COPIA: usize = 16;
#[cfg(windows)]
const MAX_ARQUIVOS_COPIA: usize = 50_000;

static CONTADOR_TEMP: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InfoArquivo {
    pub name: String,
    pub is_dir: bool,
    pub is_file: bool,
    pub size: u64,
    pub mtime: u64,
}

impl InfoArquivo {
    fn novo(name: String, pasta: bool, size: u64, mtime: u64) -> Self {
        Self {
            name,
            is_dir: pasta,
            is_file: !pasta,
            size,
            mtime,
        }
    }
}

pub struct UiAsset {
    pub tamanho: u64,
    pub etag: String,
}

#[derive(Default)]
pub struct Preparo {
    pub feitos: usize,
    pub total: usize,
    pub pronto: bool,
    pub erro: String,
}

pub struct Dados {
    /// Pasta gravável com os dados do usuário.
    pub raiz: PathBuf,
    /// Versão canônica de `raiz` para detecção segura de escape por symlink
    /// (None se o sistema não conseguiu canonicalizar; aí vale só a checagem de segmentos).
    raiz_canonica: Option<PathBuf>,
    /// Arquivos da interface embutida: caminho relativo (sem "/" inicial) -> metadados.
    pub(crate) ui: BTreeMap<String, UiAsset>,
    pub preparo: Mutex<Preparo>,
}

/// Caminho já validado dentro de uma das raízes.
pub enum Alvo {
    Ui(String),
    Disco {
        caminho: PathBuf,
        e_raiz: bool,
    },
}

fn segmento_seguro(parte: &str) -> bool {
    if parte.is_empty() || parte == "." || parte == ".." {
        return false;
    }
    if parte.contains(':') || parte.contains('\0') || parte.bytes().any(|b| b < 0x20) {
        return false;
    }
    true
}

fn semente_atualizada(raiz: &Path) -> bool {
    let marca = raiz.join(MARCA_SEMENTE);
    let Ok(arquivo) = fs::File::open(marca) else {
        return false;
    };
    let mut conteudo = String::new();
    if arquivo.take(MAX_BYTES_MARCA).read_to_string(&mut conteudo).is_err() {
        return false;
    }
    conteudo.trim() == VERSAO_SEMENTE
        && PASTAS_SEMENTE.iter().all(|p| raiz.join(p).is_dir())
}

impl Dados {
    pub fn novo<R: Runtime>(app: &AppHandle<R>) -> Result<Self, String> {
        let raiz = pasta_de_dados(app)?;
        fs::create_dir_all(raiz.join("config")).map_err(|e| e.to_string())?;
        let raiz_canonica = fs::canonicalize(&raiz).ok();
        let mut ui = BTreeMap::new();
        for (chave, bytes) in app.asset_resolver().iter() {
            let chave = chave.trim_start_matches('/');
            if !chave.is_empty() {
                let fatia: &[u8] = &bytes;
                let tamanho = fatia.len() as u64;
                // Os ativos embutidos não mudam dentro do mesmo binário:
                // usar LEVITA_BUILD_ID + tamanho evita varrer MBs de JS/CSS no boot.
                let etag = format!(
                    "\"v{}-b{}-{tamanho:x}\"",
                    env!("CARGO_PKG_VERSION"),
                    env!("LEVITA_BUILD_ID")
                );
                ui.insert(chave.to_string(), UiAsset { tamanho, etag });
            }
        }
        let pronto = semente_atualizada(&raiz);
        Ok(Dados {
            raiz,
            raiz_canonica,
            ui,
            preparo: Mutex::new(Preparo {
                pronto,
                ..Default::default()
            }),
        })
    }

    pub fn pronto(&self) -> bool {
        self.preparo.lock().map(|p| p.pronto).unwrap_or(false)
    }

    pub fn preparo_json(&self) -> Value {
        match self.preparo.lock() {
            Ok(p) => json!({ "feitos": p.feitos, "total": p.total, "pronto": p.pronto, "erro": p.erro }),
            Err(_) => json!({ "feitos": 0, "total": 0, "pronto": false, "erro": "estado indisponível" }),
        }
    }

    /// Garante que o caminho (ou seu ancestral mais próximo existente) permanece dentro da raiz.
    fn dentro_da_raiz(&self, caminho: &Path) -> bool {
        // Sem raiz canônica, comparar um caminho canônico (\\?\C:\... no Windows)
        // com um não canônico recusaria tudo e o programa não abriria nada.
        let Some(raiz_canonica) = &self.raiz_canonica else {
            return true;
        };
        let mut atual = caminho.to_path_buf();
        for _ in 0..=MAX_PROFUNDIDADE_CAMINHO {
            match fs::canonicalize(&atual) {
                Ok(canonico) => return canonico.starts_with(raiz_canonica),
                Err(erro) if erro.kind() == io::ErrorKind::NotFound => {
                    // Symlink quebrado ainda existe como link e poderia escapar em criação futura.
                    if fs::symlink_metadata(&atual).is_ok() {
                        return false;
                    }
                    if !atual.pop() {
                        break;
                    }
                }
                Err(_) => return false,
            }
        }
        false
    }

    /// Resolve "raiz/sub/arquivo" sem permitir sair da raiz (nem via symlinks).
    pub fn resolver(&self, relativo: &str) -> Option<Alvo> {
        if relativo.contains('\0') {
            return None;
        }
        let limpo: Cow<'_, str> = if relativo.contains('\\') {
            Cow::Owned(relativo.replace('\\', "/"))
        } else {
            Cow::Borrowed(relativo)
        };
        let mut raiz: Option<&str> = None;
        let mut ui_rel = String::new();
        let mut caminho = PathBuf::new();
        let mut profundidade: usize = 0;

        for parte in limpo.split('/') {
            if parte.is_empty() || parte == "." {
                continue;
            }
            if !segmento_seguro(parte) {
                return None;
            }
            profundidade += 1;
            if profundidade > MAX_PROFUNDIDADE_CAMINHO {
                return None;
            }
            match raiz {
                None => {
                    if !RAIZES.contains(&parte) {
                        return None;
                    }
                    raiz = Some(parte);
                    if parte != "ui" {
                        let mut c = PathBuf::with_capacity(
                            self.raiz.as_os_str().len() + 1 + limpo.len(),
                        );
                        c.push(&self.raiz);
                        c.push(parte);
                        caminho = c;
                    }
                }
                Some("ui") => {
                    if ui_rel.is_empty() {
                        ui_rel.reserve(limpo.len().saturating_sub(3));
                    } else {
                        ui_rel.push('/');
                    }
                    ui_rel.push_str(parte);
                }
                Some(_) => {
                    caminho.push(parte);
                }
            }
        }

        match raiz? {
            "ui" => Some(Alvo::Ui(ui_rel)),
            _ => {
                if !self.dentro_da_raiz(&caminho) {
                    return None;
                }
                Some(Alvo::Disco {
                    caminho,
                    e_raiz: profundidade == 1,
                })
            }
        }
    }

    /// Arquivo da interface embutida (aceita pasta -> index.html).
    pub fn arquivo_ui(&self, relativo: &str) -> Option<(&str, &UiAsset)> {
        let rel = relativo.trim_matches('/');
        if let Some((chave, meta)) = self.ui.get_key_value(rel) {
            return Some((chave.as_str(), meta));
        }
        let indice: Cow<'_, str> = if rel.is_empty() {
            Cow::Borrowed("index.html")
        } else {
            Cow::Owned(format!("{rel}/index.html"))
        };
        self.ui
            .get_key_value(indice.as_ref())
            .map(|(chave, meta)| (chave.as_str(), meta))
    }

    fn ui_e_pasta(&self, rel: &str) -> bool {
        let prefixo: Cow<'_, str> = if rel.is_empty() {
            Cow::Borrowed("")
        } else {
            Cow::Owned(format!("{rel}/"))
        };
        self.ui
            .range::<str, _>((Bound::Included(prefixo.as_ref()), Bound::Unbounded))
            .next()
            .map(|(k, _)| k.starts_with(prefixo.as_ref()))
            .unwrap_or(false)
    }

    pub fn stat(&self, relativo: &str) -> Option<InfoArquivo> {
        match self.resolver(relativo)? {
            Alvo::Ui(rel) => {
                let nome = rel.rsplit('/').next().unwrap_or("ui");
                if let Some(asset) = self.ui.get(&rel) {
                    Some(InfoArquivo::novo(nome.to_string(), false, asset.tamanho, 0))
                } else if self.ui_e_pasta(&rel) {
                    let label = if rel.is_empty() { "ui" } else { nome };
                    Some(InfoArquivo::novo(label.to_string(), true, 0, 0))
                } else {
                    None
                }
            }
            Alvo::Disco { caminho, .. } => {
                let meta = fs::metadata(&caminho).ok()?;
                Some(info_meta(nome_de(&caminho), &meta))
            }
        }
    }

    pub fn listar(&self, relativo: &str) -> Vec<InfoArquivo> {
        let mut itens: Vec<InfoArquivo> = Vec::new();
        match self.resolver(relativo) {
            Some(Alvo::Ui(rel)) => {
                let prefixo: Cow<'_, str> = if rel.is_empty() {
                    Cow::Borrowed("")
                } else {
                    Cow::Owned(format!("{rel}/"))
                };
                // Chaves no BTreeMap são ordenadas; pastas "a/..." ficam sempre contíguas.
                let mut ultimo_dir: Option<&str> = None;
                for (chave, asset) in self
                    .ui
                    .range::<str, _>((Bound::Included(prefixo.as_ref()), Bound::Unbounded))
                {
                    let Some(resto) = chave.strip_prefix(prefixo.as_ref()) else {
                        break;
                    };
                    if itens.len() >= MAX_ENTRADAS_LISTA {
                        break;
                    }
                    match resto.split_once('/') {
                        Some((pasta, _)) => {
                            if ultimo_dir != Some(pasta) {
                                ultimo_dir = Some(pasta);
                                itens.push(InfoArquivo::novo(pasta.to_string(), true, 0, 0));
                            }
                        }
                        None => {
                            itens.push(InfoArquivo::novo(resto.to_string(), false, asset.tamanho, 0));
                        }
                    }
                }
            }
            Some(Alvo::Disco { caminho, .. }) => {
                if let Ok(entradas) = fs::read_dir(&caminho) {
                    for entrada in entradas.flatten() {
                        if itens.len() >= MAX_ENTRADAS_LISTA {
                            break;
                        }
                        let meta = match entrada.file_type() {
                            Ok(tipo) if tipo.is_symlink() => fs::metadata(entrada.path()),
                            _ => entrada.metadata(),
                        };
                        if let Ok(meta) = meta {
                            let nome = entrada.file_name().to_string_lossy().into_owned();
                            itens.push(info_meta(nome, &meta));
                        }
                    }
                }
            }
            None => {}
        }
        itens.sort_by(|a, b| a.name.cmp(&b.name));
        itens
    }

    /// Caminho gravável (fora de "ui"). Quando `permitir_raiz` é falso, impede sobrescrever/remover raízes.
    fn gravavel(&self, relativo: &str, permitir_raiz: bool) -> Result<PathBuf, String> {
        match self.resolver(relativo) {
            Some(Alvo::Disco { caminho, e_raiz, .. }) => {
                if e_raiz && !permitir_raiz {
                    return Err("protected_root".into());
                }
                Ok(caminho)
            }
            Some(Alvo::Ui(_)) => Err("read_only".into()),
            None => Err("invalid_path".into()),
        }
    }
}

fn nome_de(caminho: &Path) -> String {
    caminho
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default()
}

pub fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn info_meta(nome: String, meta: &fs::Metadata) -> InfoArquivo {
    let mtime = mtime_ms(meta);
    let e_dir = meta.is_dir();
    let e_arq = meta.is_file();
    InfoArquivo {
        name: nome,
        is_dir: e_dir,
        is_file: e_arq,
        size: if e_arq { meta.len() } else { 0 },
        mtime,
    }
}

/// Pasta dos dados do usuário.
fn pasta_de_dados<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    if let Ok(personalizada) = std::env::var("LEVITA_DADOS") {
        if !personalizada.trim().is_empty() {
            return Ok(PathBuf::from(personalizada));
        }
    }
    #[cfg(desktop)]
    let base = app.path().app_local_data_dir();
    #[cfg(mobile)]
    let base = app.path().app_data_dir();
    base.map(|p| p.join("dados")).map_err(|e| e.to_string())
}

fn caminho_temp(destino: &Path) -> PathBuf {
    let seq = CONTADOR_TEMP.fetch_add(1, Ordering::Relaxed);
    destino.with_file_name(format!(
        ".{}.{}.{}.tmp",
        nome_de(destino),
        std::process::id(),
        seq
    ))
}

fn garantir_pasta_pai(destino: &Path, cache: Option<&mut HashSet<PathBuf>>) -> io::Result<()> {
    let Some(pai) = destino.parent() else {
        return Ok(());
    };
    if pai.as_os_str().is_empty() {
        return Ok(());
    }
    if let Some(pastas) = cache {
        if pastas.contains(pai) {
            return Ok(());
        }
        fs::create_dir_all(pai)?;
        if pastas.len() < MAX_PASTAS_CACHE {
            pastas.insert(pai.to_path_buf());
        }
        return Ok(());
    }
    fs::create_dir_all(pai)
}

fn gravar_atomico_opcoes(
    destino: &Path,
    bytes: &[u8],
    sincronizar: bool,
    cache_pastas: Option<&mut HashSet<PathBuf>>,
) -> io::Result<()> {
    garantir_pasta_pai(destino, cache_pastas)?;
    let temporario = caminho_temp(destino);
    {
        let mut arquivo = fs::File::create(&temporario)?;
        arquivo.write_all(bytes)?;
        if sincronizar {
            let _ = arquivo.sync_all();
        }
    }
    if let Err(erro) = fs::rename(&temporario, destino) {
        let _ = fs::remove_file(&temporario);
        return Err(erro);
    }
    Ok(())
}

/// Grava de forma atômica (arquivo temporário único + renomear), sem colisão em escritas concorrentes.
pub fn gravar_atomico(destino: &Path, bytes: &[u8]) -> io::Result<()> {
    gravar_atomico_opcoes(destino, bytes, true, None)
}

// ---------------------------------------------------------------------------
// Primeira execução: copia os dados que acompanham o instalador.
// ---------------------------------------------------------------------------

pub fn instalar_dados<R: Runtime>(app: &AppHandle<R>, dados: &Dados) -> Result<(), String> {
    let recursos = app
        .path()
        .resolve("dados", BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    let manifesto = app
        .fs()
        .read_to_string(recursos.join("manifesto.txt"))
        .map_err(|e| format!("manifesto dos dados não encontrado: {e}"))?;
    let itens: Vec<&str> = manifesto
        .lines()
        .map(str::trim)
        // Rejeita entradas com segmentos inseguros (preserva nomes como "Aleluia..json").
        .filter(|l| !l.is_empty() && !l.contains('\\') && l.split('/').all(segmento_seguro))
        .collect();

    #[cfg(windows)]
    if !dados.raiz.join(MARCA_SEMENTE).exists() {
        importar_levita_antigo(dados);
    }
    importar_ajustes_antigos(dados);

    if let Ok(mut p) = dados.preparo.lock() {
        p.total = itens.len();
    }
    let mut pastas_criadas: HashSet<PathBuf> = HashSet::new();
    let mut destino_buf = PathBuf::new();
    let mut origem_buf = PathBuf::new();
    let mut feitos_pendentes: usize = 0;
    let mut falhas: usize = 0;
    let mut falhas_criticas: usize = 0;
    let mut primeira_falha = String::new();

    for rel in itens {
        juntar_em(&mut destino_buf, &dados.raiz, rel);
        if !destino_buf.exists() {
            juntar_em(&mut origem_buf, &recursos, rel);
            if let Err(erro) = copiar_recurso(app, &origem_buf, &destino_buf, &mut pastas_criadas) {
                falhas += 1;
                if falha_critica_semente(rel) {
                    falhas_criticas += 1;
                }
                if primeira_falha.is_empty() {
                    primeira_falha = format!("{rel}: {erro}");
                }
                if falhas <= MAX_LOGS_FALHA_SEMENTE {
                    eprintln!("[Levita] não foi possível copiar {rel}: {erro}");
                }
            }
        }
        feitos_pendentes += 1;
        if feitos_pendentes >= LOTE_PROGRESSO_SEMENTE {
            if let Ok(mut p) = dados.preparo.lock() {
                p.feitos += feitos_pendentes;
            }
            feitos_pendentes = 0;
        }
    }
    if feitos_pendentes > 0 {
        if let Ok(mut p) = dados.preparo.lock() {
            p.feitos += feitos_pendentes;
        }
    }
    if falhas > MAX_LOGS_FALHA_SEMENTE {
        eprintln!("[Levita] total de falhas ao copiar dados: {falhas}");
    }
    if falhas_criticas > 0 {
        return Err(format!(
            "{falhas_criticas} arquivo(s) essencial(is) não foram copiados ({primeira_falha})"
        ));
    }
    // Só a marca final exige fsync; se cair no meio ou faltar arquivo essencial, o próximo boot retoma os ausentes.
    gravar_atomico(&dados.raiz.join(MARCA_SEMENTE), VERSAO_SEMENTE.as_bytes())
        .map_err(|e| e.to_string())
}

fn falha_critica_semente(rel: &str) -> bool {
    rel.starts_with("louvores/")
        || rel.starts_with("templates/")
        || rel.starts_with("locales/")
        || rel.starts_with("biblia/")
        || rel.starts_with("personalizado/")
}

fn juntar_em(destino: &mut PathBuf, base: &Path, relativo: &str) {
    destino.clear();
    destino.push(base);
    for parte in relativo.split('/').filter(|p| segmento_seguro(p)) {
        destino.push(parte);
    }
}

fn copiar_recurso<R: Runtime>(
    app: &AppHandle<R>,
    origem: &Path,
    destino: &Path,
    pastas_criadas: &mut HashSet<PathBuf>,
) -> io::Result<()> {
    #[cfg(mobile)]
    {
        // No Android os recursos ficam dentro do APK: o plugin fs sabe lê-los.
        let bytes = app.fs().read(origem.to_path_buf())?;
        return gravar_atomico_opcoes(destino, &bytes, false, Some(pastas_criadas));
    }
    #[cfg(windows)]
    {
        let _ = app;
        garantir_pasta_pai(destino, Some(pastas_criadas))?;
        let temporario = caminho_temp(destino);
        if let Err(erro) = fs::copy(origem, &temporario) {
            let _ = fs::remove_file(&temporario);
            return Err(erro);
        }
        if let Err(erro) = fs::rename(&temporario, destino) {
            let _ = fs::remove_file(&temporario);
            return Err(erro);
        }
        return Ok(());
    }
    #[cfg(all(desktop, not(windows)))]
    {
        let _ = app;
        garantir_pasta_pai(destino, Some(pastas_criadas))?;
        let temporario = caminho_temp(destino);
        let resultado = (|| -> io::Result<()> {
            let mut src = fs::File::open(origem)?;
            let mut dst = fs::File::create(&temporario)?;
            io::copy(&mut src, &mut dst)?;
            Ok(())
        })();
        if let Err(erro) = resultado {
            let _ = fs::remove_file(&temporario);
            return Err(erro);
        }
        if let Err(erro) = fs::rename(&temporario, destino) {
            let _ = fs::remove_file(&temporario);
            return Err(erro);
        }
        return Ok(());
    }
}

/// Ajustes do Levita original (~/.levita/settings.json).
fn importar_ajustes_antigos(dados: &Dados) {
    #[cfg(desktop)]
    {
        let destino = dados.raiz.join("config").join("settings.json");
        if destino.exists() {
            return;
        }
        let casa = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
        if let Some(casa) = casa {
            let antigo = PathBuf::from(casa).join(".levita").join("settings.json");
            if antigo.is_file() {
                let _ = fs::copy(antigo, destino);
            }
        }
    }
    #[cfg(mobile)]
    let _ = dados;
}

/// No Windows o Levita original ficava em %LOCALAPPDATA%\Levita\app. Se existir,
/// os louvores, temas e apresentações do usuário são trazidos de lá.
#[cfg(windows)]
fn importar_levita_antigo(dados: &Dados) {
    let Some(local) = std::env::var_os("LOCALAPPDATA") else {
        return;
    };
    let antigo = PathBuf::from(local).join("Levita").join("app");
    if !antigo.join("ui").is_dir() {
        return;
    }
    for pasta in PASTAS_SEMENTE {
        let origem = antigo.join(pasta);
        if origem.is_dir() {
            copiar_pasta_iterativo(&origem, &dados.raiz.join(pasta));
        }
    }
}

/// Cópia iterativa com limite de profundidade e contagem (NASA Power of Ten Rules 1 & 2).
#[cfg(windows)]
fn copiar_pasta_iterativo(origem_raiz: &Path, destino_raiz: &Path) {
    let mut pilha: Vec<(PathBuf, PathBuf, usize)> = vec![(origem_raiz.to_path_buf(), destino_raiz.to_path_buf(), 0)];
    let mut copiados: usize = 0;

    while let Some((origem, destino, profundidade)) = pilha.pop() {
        if profundidade > MAX_PROFUNDIDADE_COPIA || copiados >= MAX_ARQUIVOS_COPIA {
            continue;
        }
        let Ok(entradas) = fs::read_dir(&origem) else {
            continue;
        };
        let _ = fs::create_dir_all(&destino);
        for entrada in entradas.flatten() {
            if copiados >= MAX_ARQUIVOS_COPIA {
                break;
            }
            let nome = entrada.file_name();
            if nome == "__pycache__" {
                continue;
            }
            let Ok(tipo) = entrada.file_type() else {
                continue;
            };
            if tipo.is_symlink() {
                continue;
            }
            let caminho = entrada.path();
            let alvo = destino.join(&nome);
            if tipo.is_dir() && profundidade < MAX_PROFUNDIDADE_COPIA {
                pilha.push((caminho, alvo, profundidade + 1));
            } else if tipo.is_file() && !alvo.exists() {
                if fs::copy(&caminho, &alvo).is_ok() {
                    copiados += 1;
                }
            }
        }
    }
}

#[allow(dead_code)]
pub fn pastas_semente() -> &'static [&'static str] {
    PASTAS_SEMENTE
}

// ---------------------------------------------------------------------------
// Comandos de escrita (as leituras são feitas por GET no protocolo levita://).
// ---------------------------------------------------------------------------

type Estado<'a> = State<'a, crate::Estado>;

fn erro_io(e: io::Error) -> String {
    format!("io_error: {e}")
}

#[tauri::command]
pub async fn fs_escrever(estado: Estado<'_>, request: Request<'_>) -> Result<(), String> {
    let cabecalho = request
        .headers()
        .get("x-levita-caminho")
        .and_then(|v| v.to_str().ok())
        .ok_or("invalid_path")?;
    let relativo = percent_encoding::percent_decode_str(cabecalho)
        .decode_utf8()
        .map_err(|_| "invalid_path")?
        .to_string();
    let destino = estado.dados.gravavel(&relativo, false)?;
    match request.body() {
        InvokeBody::Raw(bytes) => {
            if bytes.len() > LIMITE_ESCRITA_BYTES {
                return Err("payload_too_large".into());
            }
            gravar_atomico(&destino, bytes).map_err(erro_io)
        }
        InvokeBody::Json(Value::Array(lista)) => {
            if lista.len() > LIMITE_ESCRITA_BYTES {
                return Err("payload_too_large".into());
            }
            let mut bytes = Vec::new();
            bytes
                .try_reserve_exact(lista.len())
                .map_err(|_| "payload_too_large".to_string())?;
            for v in lista {
                bytes.push(v.as_u64().unwrap_or(0) as u8);
            }
            gravar_atomico(&destino, &bytes).map_err(erro_io)
        }
        InvokeBody::Json(Value::Null) => gravar_atomico(&destino, &[]).map_err(erro_io),
        _ => Err("corpo inválido".into()),
    }
}

#[tauri::command]
pub async fn fs_criar_pasta(estado: Estado<'_>, caminho: String) -> Result<(), String> {
    let destino = estado.dados.gravavel(&caminho, true)?;
    fs::create_dir_all(destino).map_err(erro_io)
}

#[tauri::command]
pub async fn fs_remover(estado: Estado<'_>, caminho: String, recursivo: bool) -> Result<(), String> {
    let destino = estado.dados.gravavel(&caminho, false)?;
    let resultado = match fs::symlink_metadata(&destino) {
        Err(_) => Ok(()),
        Ok(meta) if meta.is_dir() => {
            if recursivo {
                fs::remove_dir_all(&destino)
            } else {
                fs::remove_dir(&destino)
            }
        }
        Ok(_) => fs::remove_file(&destino),
    };
    resultado.map_err(erro_io)
}

#[tauri::command]
pub async fn fs_renomear(estado: Estado<'_>, de: String, para: String) -> Result<(), String> {
    let origem = estado.dados.gravavel(&de, false)?;
    let destino = estado
        .dados
        .gravavel(&para, false)
        .map_err(|_| "invalid_destination".to_string())?;
    if let Some(pai) = destino.parent() {
        fs::create_dir_all(pai).map_err(erro_io)?;
    }
    fs::rename(origem, destino).map_err(erro_io)
}

/// Pasta de dados (mostrada nos Ajustes / útil para backup).
#[tauri::command]
pub fn pasta_dos_dados(estado: Estado<'_>) -> String {
    estado.dados.raiz.to_string_lossy().to_string()
}
