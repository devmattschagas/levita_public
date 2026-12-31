//! Janelas, monitores, seleção de arquivos e conversão de ODP
//! (equivalentes a display_utils.py / window_utils.py do original).
//!
//! Segurança & Disciplina NASA Power of Ten:
//! - Allowlist estrita de rotas `/ui/*.html` ao abrir janelas nativas.
//! - Cache `Escolhidos` limitado em tamanho (`MAX_ESCOLHIDOS`) com contador monotônico.
//! - Subprocesso `soffice` com pasta temporária única e timeout rígido (sem travamento infinito).

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
#[cfg(desktop)]
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::ipc::Response;
#[cfg(desktop)]
use tauri::Runtime;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_fs::{FilePath, FsExt};

#[cfg(desktop)]
use crate::protocolo;

const MAX_ESCOLHIDOS: usize = 512;
const LIMITE_ODP_BYTES: usize = 64 * 1024 * 1024;
#[cfg(desktop)]
const LIMITE_ODP_PDF_BYTES: u64 = 256 * 1024 * 1024;
#[cfg(desktop)]
const MAX_EXTENSOES_DIALOGO: usize = 64;
#[cfg(desktop)]
const MAX_DIMENSAO_JANELA: f64 = 16_384.0;
#[cfg(desktop)]
const TIMEOUT_ODP_SEGUNDOS: u64 = 60;
#[cfg(desktop)]
const MAX_POLL_ODP: usize = 600;

#[cfg(desktop)]
const PAGINAS_PERMITIDAS: &[&str] = &[
    "/ui/index.html",
    "/ui/projection.html",
    "/ui/editor_louvores.html",
    "/ui/editor_temas.html",
    "/ui/editor_personalizado.html",
    "/ui/import_louvores.html",
];

static CONTADOR_ID: AtomicU64 = AtomicU64::new(1);

// ---------------------------------------------------------------------------
// Monitores
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn monitores(app: AppHandle) -> Result<Vec<Value>, String> {
    let lista = app.available_monitors().map_err(|e| e.to_string())?;
    let principal = app.primary_monitor().ok().flatten();
    let mut saida = Vec::with_capacity(lista.len());
    for (indice, monitor) in lista.iter().enumerate() {
        let escala_bruta = monitor.scale_factor();
        let escala = if escala_bruta.is_finite() && escala_bruta > 0.0 {
            escala_bruta
        } else {
            1.0
        };
        let posicao = monitor.position();
        let tamanho = monitor.size();
        let area = monitor.work_area();
        let e_principal = principal
            .as_ref()
            .map(|p| p.position() == posicao && p.size() == tamanho)
            .unwrap_or(indice == 0);
        saida.push(json!({
            "id": format!("display-{}", indice + 1),
            "name": monitor.name().cloned().unwrap_or_else(|| format!("Monitor {}", indice + 1)),
            "x": posicao.x,
            "y": posicao.y,
            "width": tamanho.width,
            "height": tamanho.height,
            "workX": area.position.x,
            "workY": area.position.y,
            "workWidth": area.size.width,
            "workHeight": area.size.height,
            "scaleFactor": escala,
            "logicalWidth": (tamanho.width as f64 / escala).round(),
            "logicalHeight": (tamanho.height as f64 / escala).round(),
            "logicalWorkWidth": (area.size.width as f64 / escala).round(),
            "logicalWorkHeight": (area.size.height as f64 / escala).round(),
            "primary": e_principal,
        }));
    }
    Ok(saida)
}

/// Tamanho da janela principal, como compute_safe_main_window_geometry do original.
#[cfg(desktop)]
pub fn geometria_principal<R: Runtime>(app: &AppHandle<R>) -> (f64, f64, f64, f64) {
    let (largura, altura) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let escala_bruta = m.scale_factor();
            let escala = if escala_bruta.is_finite() && escala_bruta > 0.0 {
                escala_bruta
            } else {
                1.0
            };
            let area = m.work_area();
            (
                (area.size.width as f64 / escala).round(),
                (area.size.height as f64 / escala).round(),
            )
        })
        .unwrap_or((1280.0, 768.0));
    let alvo_l = (largura - 48.0).clamp(780.0, 1320.0);
    let alvo_a = (altura - 48.0).clamp(540.0, 840.0);
    let min_l = alvo_l.clamp(640.0, 900.0);
    let min_a = alvo_a.clamp(480.0, 600.0);
    (alvo_l, alvo_a, min_l, min_a)
}

// ---------------------------------------------------------------------------
// Janelas
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct PedidoJanela {
    label: String,
    caminho: String,
    title: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    min_width: Option<f64>,
    min_height: Option<f64>,
    fullscreen: Option<bool>,
    resizable: Option<bool>,
    focus: Option<bool>,
    background: Option<String>,
}

#[cfg(desktop)]
fn label_valido(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 64
        && label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[cfg(desktop)]
fn caminho_janela_permitido(caminho: &str) -> bool {
    let base = caminho.split(['?', '#']).next().unwrap_or("");
    PAGINAS_PERMITIDAS.contains(&base)
}

#[cfg(desktop)]
fn dimensao_valida(largura: f64, altura: f64) -> bool {
    largura.is_finite()
        && altura.is_finite()
        && largura >= 200.0
        && altura >= 150.0
        && largura <= MAX_DIMENSAO_JANELA
        && altura <= MAX_DIMENSAO_JANELA
}

#[tauri::command]
pub async fn abrir_janela(app: AppHandle, pedido: PedidoJanela) -> Result<bool, String> {
    if let Some(janela) = app.get_webview_window(&pedido.label) {
        let _ = janela.set_focus();
        return Ok(true);
    }
    #[cfg(mobile)]
    {
        let _ = pedido;
        return Err("Este aparelho não abre janelas extras.".into());
    }
    #[cfg(desktop)]
    {
        if !label_valido(&pedido.label) {
            return Err("Identificador de janela inválido.".into());
        }
        if !caminho_janela_permitido(&pedido.caminho) {
            return Err("Rota de janela não permitida.".into());
        }
        let mut construtor = tauri::WebviewWindowBuilder::new(
            &app,
            &pedido.label,
            protocolo::url_app(&pedido.caminho),
        )
        .use_https_scheme(true)
        .title(pedido.title.clone().unwrap_or_else(|| "Levita".into()));
        if let (Some(largura), Some(altura)) = (pedido.width, pedido.height) {
            if dimensao_valida(largura, altura) {
                construtor = construtor.inner_size(largura, altura);
            }
        }
        if let (Some(x), Some(y)) = (pedido.x, pedido.y) {
            if x.is_finite() && y.is_finite() && x.abs() <= MAX_DIMENSAO_JANELA * 4.0 && y.abs() <= MAX_DIMENSAO_JANELA * 4.0 {
                construtor = construtor.position(x, y);
            } else {
                construtor = construtor.center();
            }
        } else {
            construtor = construtor.center();
        }
        if let (Some(largura), Some(altura)) = (pedido.min_width, pedido.min_height) {
            if dimensao_valida(largura, altura) {
                construtor = construtor.min_inner_size(largura, altura);
            }
        }
        let tela_cheia = pedido.fullscreen.unwrap_or(false);
        if tela_cheia {
            construtor = construtor.decorations(false).fullscreen(true);
        }
        if let Some(redimensionavel) = pedido.resizable {
            construtor = construtor.resizable(redimensionavel);
        }
        if let Some(foco) = pedido.focus {
            construtor = construtor.focused(foco);
        }
        if let Some(cor) = pedido.background.as_deref().and_then(cor_hex) {
            construtor = construtor.background_color(cor);
        }
        construtor.build().map_err(|e| e.to_string())?;
        // Retorno explícito: o bloco é condicional por plataforma (ver commit 4c1e586).
        return Ok(true);
    }
}

#[cfg(desktop)]
fn cor_hex(valor: &str) -> Option<tauri::window::Color> {
    let hex = valor.trim().trim_start_matches('#');
    if hex.len() != 6 || !hex.is_ascii() {
        return None;
    }
    let canal = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
    Some(tauri::window::Color(canal(0)?, canal(2)?, canal(4)?, 255))
}

#[tauri::command]
pub async fn fechar_janela(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(janela) = app.get_webview_window(&label) {
        janela.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn focar_janela(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(janela) = app.get_webview_window(&label) {
        #[cfg(desktop)]
        let _ = janela.unminimize();
        janela.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn janelas_abertas(app: AppHandle) -> Vec<String> {
    app.webview_windows().keys().cloned().collect()
}

// ---------------------------------------------------------------------------
// Seleção de arquivos (importar louvores, Bíblias, imagens)
// ---------------------------------------------------------------------------

#[derive(Default)]
struct MapaEscolhidos {
    itens: HashMap<String, FilePath>,
    ordem: VecDeque<String>,
}

#[derive(Default)]
pub struct Escolhidos(Mutex<MapaEscolhidos>);

fn nome_do_arquivo(caminho: &FilePath) -> String {
    match caminho {
        FilePath::Path(p) => p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "arquivo".into()),
        FilePath::Url(url) => {
            // content://.../document/primary%3ADownload%2FLouvor.pptx
            let ultimo = url
                .path_segments()
                .and_then(|mut s| s.next_back())
                .unwrap_or("");
            let decodificado = percent_encoding::percent_decode_str(ultimo)
                .decode_utf8_lossy()
                .to_string();
            decodificado
                .rsplit(['/', ':'])
                .next()
                .filter(|n| !n.is_empty())
                .unwrap_or("arquivo")
                .to_string()
        }
    }
}

#[tauri::command]
pub async fn escolher_arquivos(
    app: AppHandle,
    escolhidos: State<'_, Escolhidos>,
    multiplo: bool,
    extensoes: Vec<String>,
) -> Result<Vec<String>, String> {
    #[allow(unused_mut)]
    let mut dialogo = app.dialog().file();
    #[cfg(desktop)]
    {
        let mut lista: Vec<String> = Vec::new();
        for ext in extensoes.iter().take(MAX_EXTENSOES_DIALOGO) {
            let limpa = ext.trim().trim_start_matches('.');
            if limpa.is_empty() || limpa.len() > 16 {
                continue;
            }
            for variante in [limpa.to_lowercase(), limpa.to_uppercase()] {
                if !lista.contains(&variante) {
                    lista.push(variante);
                }
            }
            if !lista.iter().any(|item| item.as_str() == limpa) {
                lista.push(limpa.to_string());
            }
        }
        if !lista.is_empty() {
            let refs: Vec<&str> = lista.iter().map(String::as_str).collect();
            dialogo = dialogo.add_filter("Arquivos compatíveis", &refs);
        }
    }
    #[cfg(mobile)]
    let _ = &extensoes;
    let caminhos: Vec<FilePath> = if multiplo {
        dialogo.blocking_pick_files().unwrap_or_default()
    } else {
        dialogo.blocking_pick_file().into_iter().collect()
    };
    let mut mapa = escolhidos.0.lock().map_err(|e| e.to_string())?;
    let mut ids = Vec::with_capacity(caminhos.len());
    for caminho in caminhos {
        let seq = CONTADOR_ID.fetch_add(1, Ordering::Relaxed);
        let id = format!("escolhido:{seq}/{}", nome_do_arquivo(&caminho));
        while mapa.itens.len() >= MAX_ESCOLHIDOS {
            if let Some(antigo) = mapa.ordem.pop_front() {
                mapa.itens.remove(&antigo);
            } else {
                break;
            }
        }
        mapa.ordem.push_back(id.clone());
        mapa.itens.insert(id.clone(), caminho);
        ids.push(id);
    }
    Ok(ids)
}

#[tauri::command]
pub async fn ler_escolhido(
    app: AppHandle,
    escolhidos: State<'_, Escolhidos>,
    id: String,
) -> Result<Response, String> {
    let caminho = escolhidos
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .itens
        .get(&id)
        .cloned()
        .ok_or("Arquivo não encontrado.")?;
    let bytes = app.fs().read(caminho).map_err(|e| e.to_string())?;
    Ok(Response::new(bytes))
}

// ---------------------------------------------------------------------------
// ODP -> PDF pelo LibreOffice (com pasta única e timeout rígido)
// ---------------------------------------------------------------------------

#[cfg(desktop)]
struct LimparPasta(std::path::PathBuf);

#[cfg(desktop)]
impl Drop for LimparPasta {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(desktop)]
fn ler_pdf_limitado(caminho: &std::path::Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut arquivo = std::fs::File::open(caminho).ok()?;
    let meta = arquivo.metadata().ok()?;
    if !meta.is_file() || meta.len() > LIMITE_ODP_PDF_BYTES {
        return None;
    }
    let tamanho = usize::try_from(meta.len()).ok()?;
    let mut buffer = Vec::new();
    buffer.try_reserve_exact(tamanho).ok()?;
    arquivo.read_to_end(&mut buffer).ok()?;
    Some(buffer)
}

#[tauri::command]
pub async fn converter_odp(request: tauri::ipc::Request<'_>) -> Result<Response, String> {
    let bytes: &[u8] = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => {
            if bytes.len() > LIMITE_ODP_BYTES {
                return Err("Arquivo ODP muito grande.".into());
            }
            bytes.as_slice()
        }
        _ => return Err("corpo inválido".into()),
    };
    #[cfg(mobile)]
    {
        let _ = bytes;
        return Err("missing dependencies".into());
    }
    #[cfg(desktop)]
    {
        let soffice = localizar_soffice().ok_or("missing dependencies")?;
        let seq = CONTADOR_ID.fetch_add(1, Ordering::Relaxed);
        let pasta = std::env::temp_dir().join(format!("levita-odp-{}-{seq}", std::process::id()));
        let _ = std::fs::remove_dir_all(&pasta);
        std::fs::create_dir_all(&pasta).map_err(|e| e.to_string())?;
        let _limpeza = LimparPasta(pasta.clone());
        let entrada = pasta.join("apresentacao.odp");
        std::fs::write(&entrada, bytes).map_err(|e| e.to_string())?;
        let mut comando = std::process::Command::new(soffice);
        comando
            .arg("--headless")
            .arg("--convert-to")
            .arg("pdf")
            .arg("--outdir")
            .arg(&pasta)
            .arg(&entrada)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            comando.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut filho = comando.spawn().map_err(|e| e.to_string())?;
        let prazo = Instant::now() + Duration::from_secs(TIMEOUT_ODP_SEGUNDOS);
        let mut sucesso = false;
        let mut terminou = false;
        for _ in 0..MAX_POLL_ODP {
            match filho.try_wait() {
                Ok(Some(status)) => {
                    sucesso = status.success();
                    terminou = true;
                    break;
                }
                Ok(None) => {
                    if Instant::now() >= prazo {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(_) => {
                    let _ = filho.kill();
                    let _ = filho.wait();
                    return Err("Falha ao converter o ODP.".into());
                }
            }
        }
        if !terminou {
            let _ = filho.kill();
            let _ = filho.wait();
            return Err("Tempo limite excedido ao converter o ODP.".into());
        }
        let pdf = if sucesso {
            ler_pdf_limitado(&pasta.join("apresentacao.pdf"))
        } else {
            None
        };
        return match (sucesso, pdf) {
            (true, Some(pdf)) => Ok(Response::new(pdf)),
            _ => Err("Falha ao converter o ODP.".into()),
        };
    }
}

#[cfg(desktop)]
fn localizar_soffice() -> Option<std::path::PathBuf> {
    let nomes: &[&str] = if cfg!(windows) {
        &["soffice.exe", "soffice.com"]
    } else {
        &["soffice", "libreoffice"]
    };
    if let Some(caminho) = std::env::var_os("PATH") {
        for pasta in std::env::split_paths(&caminho) {
            for nome in nomes {
                let candidato = pasta.join(nome);
                if candidato.is_file() {
                    return Some(candidato);
                }
            }
        }
    }
    let fixos: &[&str] = if cfg!(windows) {
        &[
            r"C:\Program Files\LibreOffice\program\soffice.exe",
            r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        ]
    } else {
        &[
            "/usr/bin/soffice",
            "/usr/lib/libreoffice/program/soffice",
            "/opt/libreoffice/program/soffice",
            "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        ]
    };
    fixos
        .iter()
        .map(std::path::PathBuf::from)
        .find(|p| p.is_file())
}
