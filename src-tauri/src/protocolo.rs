//! Protocolo `levita://` — faz o papel do servidor local (local_server.py) do
//! Levita original: uma única origem que serve a interface (`/ui/...`), as
//! pastas de dados (`/louvores/...`, `/templates/...`, também em `/assets/...`)
//! com suporte a Range para vídeos, e as leituras do motor (`/__fs/...`).
//!
//! Segurança & Desempenho:
//! - Zero `.unwrap()` em runtime (respostas seguras mesmo em erro de cabeçalho).
//! - CORS restrito à própria origem do aplicativo (sem wildcard `*`).
//! - Todas as rotas usam `Dados::resolver` (contenção estrita de caminhos e symlinks).
//! - Cache agressivo para ativos imutáveis embutidos em `/ui/` (fontes, CSS, JS).

use std::borrow::Cow;
use std::fs;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl};

use crate::dados::{Alvo, Dados};

pub const ESQUEMA: &str = "levita";

/// Pastas servidas por URL (mesmos nomes do servidor original).
const MONTAGENS: &[&str] = &[
    "louvores",
    "templates",
    "personalizado",
    "videos",
    "acessibilidade",
    "locales",
    "biblia",
    "config",
];

/// Maior pedaço devolvido numa resposta com Range (vídeos grandes).
const PEDACO_MAXIMO: u64 = 4 * 1024 * 1024;
/// Limite de leitura integral em memória para requisições sem Range. O original
/// não tinha limite; 64 MB recusava PPTX/vídeos comuns, então fica em 1 GB
/// (só protege contra arquivos absurdos). Vídeos usam Range e não chegam aqui.
const LIMITE_LEITURA_INTEGRAL: u64 = 1024 * 1024 * 1024;

/// Origem do protocolo em cada plataforma.
pub fn origem() -> &'static str {
    #[cfg(any(windows, target_os = "android"))]
    {
        "https://levita.localhost"
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        "levita://localhost"
    }
}

/// URL de uma página do app (caminho começando com "/").
pub fn url_app(caminho: &str) -> WebviewUrl {
    let caminho = if caminho.starts_with('/') {
        caminho.to_string()
    } else {
        format!("/{caminho}")
    };
    let padrao = format!("{}/ui/index.html", origem());
    let url: Url = format!("{}{}", origem(), caminho)
        .parse()
        .or_else(|_| padrao.parse())
        .expect("origem interna do Levita inválida");
    #[cfg(any(windows, target_os = "android"))]
    {
        WebviewUrl::External(url)
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        WebviewUrl::CustomProtocol(url)
    }
}

pub fn responder<R: Runtime>(app: &AppHandle<R>, pedido: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let estado = app.state::<crate::Estado>();
    let dados = &estado.dados;
    let caminho = percent_encoding::percent_decode_str(pedido.uri().path()).decode_utf8_lossy();
    let consulta = pedido.uri().query().unwrap_or("");

    if pedido.method() == Method::OPTIONS {
        return finalizar(base(StatusCode::NO_CONTENT), Vec::new());
    }

    match caminho.as_ref() {
        "/" | "" => redirecionar(if dados.pronto() {
            "/ui/index.html"
        } else {
            "/__preparando"
        }),
        "/__preparando" => html(PAGINA_PREPARO),
        "/__preparando/estado" => json(StatusCode::OK, &dados.preparo_json()),
        c if c.starts_with("/__fs/") => leitura_fs(app, dados, &c["/__fs/".len()..], consulta),
        c => servir(app, dados, c, &pedido),
    }
}

fn base(status: StatusCode) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origem())
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
}

fn finalizar(construtor: tauri::http::response::Builder, corpo: Vec<u8>) -> Response<Vec<u8>> {
    construtor
        .body(corpo)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn texto(status: StatusCode, mensagem: &str) -> Response<Vec<u8>> {
    finalizar(
        base(status).header(header::CONTENT_TYPE, "text/plain; charset=utf-8"),
        mensagem.as_bytes().to_vec(),
    )
}

fn html(conteudo: &str) -> Response<Vec<u8>> {
    finalizar(
        base(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::CONTENT_LENGTH, conteudo.len().to_string()),
        conteudo.as_bytes().to_vec(),
    )
}

fn json<T: Serialize>(status: StatusCode, valor: &T) -> Response<Vec<u8>> {
    let corpo = serde_json::to_vec(valor).unwrap_or_default();
    finalizar(
        base(status)
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::CONTENT_LENGTH, corpo.len().to_string()),
        corpo,
    )
}

fn redirecionar(destino: &str) -> Response<Vec<u8>> {
    finalizar(
        base(StatusCode::FOUND).header(header::LOCATION, destino),
        Vec::new(),
    )
}

fn parametro<'a>(consulta: &'a str, nome: &str) -> Option<Cow<'a, str>> {
    for par in consulta.split('&') {
        let (k, v) = par.split_once('=').unwrap_or((par, ""));
        if k != nome {
            continue;
        }
        return if v.contains('+') {
            let espacos = v.replace('+', " ");
            Some(Cow::Owned(
                percent_encoding::percent_decode_str(&espacos)
                    .decode_utf8_lossy()
                    .into_owned(),
            ))
        } else {
            Some(percent_encoding::percent_decode_str(v).decode_utf8_lossy())
        };
    }
    None
}

/// GET /__fs/{stat,list,read}?path=raiz/sub/arquivo
fn leitura_fs<R: Runtime>(
    app: &AppHandle<R>,
    dados: &Dados,
    operacao: &str,
    consulta: &str,
) -> Response<Vec<u8>> {
    let relativo = parametro(consulta, "path").unwrap_or(Cow::Borrowed(""));
    match operacao {
        "stat" => json(StatusCode::OK, &dados.stat(relativo.as_ref())),
        "list" => json(StatusCode::OK, &dados.listar(relativo.as_ref())),
        "read" => {
            let resultado: Result<(Vec<u8>, u64, u64), io::ErrorKind> =
                match dados.resolver(relativo.as_ref()) {
                    Some(Alvo::Disco { caminho, .. }) => {
                        ler_limitado_com_meta(&caminho, LIMITE_LEITURA_INTEGRAL)
                    }
                    // O motor lê page.json e os fragmentos HTML pela mesma API
                    // de leitura que usa para os arquivos da biblioteca.
                    Some(Alvo::Ui(rel)) => dados
                        .arquivo_ui(&rel)
                        .and_then(|(chave, _)| app.asset_resolver().get(chave.to_string()))
                        .map(|asset| {
                            let bytes = asset.bytes().to_vec();
                            let tamanho = bytes.len() as u64;
                            (bytes, 0u64, tamanho)
                        })
                        .ok_or(io::ErrorKind::NotFound),
                    None => {
                        return json(
                            StatusCode::BAD_REQUEST,
                            &serde_json::json!({ "error": "invalid_path", "path": relativo.as_ref() }),
                        )
                    }
                };
            match resultado {
                Ok((bytes, mtime, tamanho)) => finalizar(
                    base(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "application/octet-stream")
                        .header(header::CACHE_CONTROL, "no-store")
                        .header("x-levita-mtime", mtime.to_string())
                        .header("x-levita-size", tamanho.to_string())
                        .header(header::CONTENT_LENGTH, bytes.len().to_string()),
                    bytes,
                ),
                Err(io::ErrorKind::NotFound) => {
                    json(StatusCode::NOT_FOUND, &serde_json::json!({ "error": "not_found" }))
                }
                Err(kind) => json(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    &serde_json::json!({ "error": "io_error", "kind": format!("{kind:?}") }),
                ),
            }
        }
        _ => json(
            StatusCode::NOT_FOUND,
            &serde_json::json!({ "error": "unknown_operation" }),
        ),
    }
}

fn ler_limitado_com_meta(caminho: &Path, limite: u64) -> Result<(Vec<u8>, u64, u64), io::ErrorKind> {
    let mut arquivo = fs::File::open(caminho).map_err(|e| e.kind())?;
    let meta = arquivo.metadata().map_err(|e| e.kind())?;
    if !meta.is_file() {
        return Err(io::ErrorKind::NotFound);
    }
    let len = meta.len();
    if len > limite {
        return Err(io::ErrorKind::InvalidData);
    }
    let tamanho = usize::try_from(len).map_err(|_| io::ErrorKind::InvalidData)?;
    let mtime = crate::dados::mtime_ms(&meta);
    let mut buffer = Vec::new();
    buffer
        .try_reserve_exact(tamanho)
        .map_err(|_| io::ErrorKind::Other)?;
    arquivo.read_to_end(&mut buffer).map_err(|e| e.kind())?;
    Ok((buffer, mtime, len))
}

fn extensao_ascii_lower<'a>(nome: &str, buf: &'a mut [u8; 16]) -> Option<&'a [u8]> {
    let (_, ext) = nome.rsplit_once('.')?;
    if ext.is_empty() || ext.len() > buf.len() || ext.contains('/') || ext.contains('\\') {
        return None;
    }
    ext_para_lower(ext, buf)
}

fn ext_para_lower<'a>(ext: &str, buf: &'a mut [u8; 16]) -> Option<&'a [u8]> {
    if ext.is_empty() || ext.len() > buf.len() {
        return None;
    }
    for (dst, &src) in buf.iter_mut().zip(ext.as_bytes()) {
        *dst = src.to_ascii_lowercase();
    }
    Some(&buf[..ext.len()])
}

pub(crate) fn ui_imutavel(chave: &str) -> bool {
    let mut buf = [0u8; 16];
    matches!(
        extensao_ascii_lower(chave, &mut buf),
        Some(b"woff2" | b"woff" | b"ttf" | b"otf" | b"png" | b"ico" | b"svg")
    )
}

fn cache_ui(chave: &str) -> &'static str {
    if ui_imutavel(chave) {
        "public, max-age=31536000, immutable"
    } else {
        // JS e CSS mudam a cada versão do app com o mesmo endereço (?v=...): com cache de
        // um dia o celular seguia com a interface antiga depois de atualizar o APK.
        "no-cache"
    }
}

fn etag_corresponde(cabecalho: &str, etag: &str) -> bool {
    let alvo = etag.strip_prefix("W/").unwrap_or(etag);
    for parte in cabecalho.split(',') {
        let item = parte.trim();
        if item == "*" {
            return true;
        }
        let item = item.strip_prefix("W/").unwrap_or(item);
        if item == alvo {
            return true;
        }
    }
    false
}

fn etag_disco(meta: &fs::Metadata) -> String {
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("W/\"{:x}-{mtime_ns:x}\"", meta.len())
}

fn nao_modificado(etag: &str, cache_control: &'static str) -> Response<Vec<u8>> {
    finalizar(
        base(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag)
            .header(header::CACHE_CONTROL, cache_control),
        Vec::new(),
    )
}

fn servir<R: Runtime>(
    app: &AppHandle<R>,
    dados: &Dados,
    caminho: &str,
    pedido: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let limpo: Cow<'_, str> = if caminho.contains('\\') {
        Cow::Owned(caminho.replace('\\', "/"))
    } else {
        Cow::Borrowed(caminho)
    };
    if limpo
        .split('/')
        .any(|p| p == ".." || p.contains(':') || p.contains('\0'))
    {
        return texto(StatusCode::NOT_FOUND, "Não encontrado");
    }
    let mut it = limpo.split('/').filter(|p| !p.is_empty());
    let Some(primeira) = it.next() else {
        return texto(StatusCode::NOT_FOUND, "Não encontrado");
    };
    let (montagem, relativo) = if primeira == "assets" {
        let Some(m) = it.next() else {
            return texto(StatusCode::NOT_FOUND, "Não encontrado");
        };
        let pos = limpo
            .trim_start_matches('/')
            .strip_prefix("assets")
            .map(|s| s.trim_start_matches('/'))
            .unwrap_or("");
        (m, pos)
    } else {
        (primeira, limpo.trim_start_matches('/'))
    };

    let e_head = pedido.method() == Method::HEAD;

    if montagem == "ui" {
        let Some(Alvo::Ui(rel)) = dados.resolver(relativo) else {
            return texto(StatusCode::NOT_FOUND, "Não encontrado");
        };
        let Some((chave, meta)) = dados.arquivo_ui(&rel) else {
            return texto(StatusCode::NOT_FOUND, "Não encontrado");
        };
        let cache = cache_ui(chave);
        if let Some(inm) = pedido.headers().get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) {
            if etag_corresponde(inm, &meta.etag) {
                return nao_modificado(&meta.etag, cache);
            }
        }
        let mime = tipo_mime(chave);
        if e_head {
            return finalizar(
                base(StatusCode::OK)
                    .header(header::CONTENT_TYPE, mime)
                    .header(header::CACHE_CONTROL, cache)
                    .header(header::ETAG, meta.etag.as_str())
                    .header(header::CONTENT_LENGTH, meta.tamanho.to_string()),
                Vec::new(),
            );
        }
        return match app.asset_resolver().get(chave.to_string()) {
            Some(asset) => {
                let bytes = asset.bytes();
                finalizar(
                    base(StatusCode::OK)
                        .header(header::CONTENT_TYPE, mime)
                        .header(header::CACHE_CONTROL, cache)
                        .header(header::ETAG, meta.etag.as_str())
                        .header(header::CONTENT_LENGTH, bytes.len().to_string()),
                    bytes.to_vec(),
                )
            }
            None => texto(StatusCode::NOT_FOUND, "Não encontrado"),
        };
    }

    if !MONTAGENS.contains(&montagem) {
        return texto(StatusCode::NOT_FOUND, "Não encontrado");
    }
    let Some(Alvo::Disco { mut caminho, .. }) = dados.resolver(relativo) else {
        return texto(StatusCode::NOT_FOUND, "Não encontrado");
    };
    if caminho.is_dir() {
        caminho.push("index.html");
    }
    servir_arquivo(&caminho, pedido, e_head)
}

fn servir_arquivo(arquivo: &Path, pedido: &Request<Vec<u8>>, e_head: bool) -> Response<Vec<u8>> {
    let cab_range = pedido.headers().get(header::RANGE).and_then(|v| v.to_str().ok());
    let cab_inm = pedido
        .headers()
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok());

    let cache = cache_disco(arquivo);
    // Em revalidações (If-None-Match sem Range) e HEAD, só stat evita abrir/ler o arquivo.
    if cab_range.is_none() && (cab_inm.is_some() || e_head) {
        let Ok(meta) = fs::metadata(arquivo) else {
            return texto(StatusCode::NOT_FOUND, "Não encontrado");
        };
        if !meta.is_file() {
            return texto(StatusCode::NOT_FOUND, "Não encontrado");
        }
        let etag = etag_disco(&meta);
        if let Some(inm) = cab_inm {
            if etag_corresponde(inm, &etag) {
                return nao_modificado(&etag, cache);
            }
        }
        if e_head {
            let mime = tipo_mime_path(arquivo);
            return finalizar(
                base(StatusCode::OK)
                    .header(header::CONTENT_TYPE, mime)
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(header::CACHE_CONTROL, cache)
                    .header(header::ETAG, etag.as_str())
                    .header(header::CONTENT_LENGTH, meta.len().to_string()),
                Vec::new(),
            );
        }
    }

    let Ok(mut handle) = fs::File::open(arquivo) else {
        return texto(StatusCode::NOT_FOUND, "Não encontrado");
    };
    let Ok(meta) = handle.metadata() else {
        return texto(StatusCode::NOT_FOUND, "Não encontrado");
    };
    if !meta.is_file() {
        return texto(StatusCode::NOT_FOUND, "Não encontrado");
    }
    let tamanho = meta.len();
    let etag = etag_disco(&meta);
    let mime = tipo_mime_path(arquivo);
    let faixa = cab_range.and_then(|v| ler_faixa(v, tamanho));

    match faixa {
        Some(Err(())) => finalizar(
            base(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{tamanho}")),
            Vec::new(),
        ),
        Some(Ok((inicio, fim))) => {
            let fim = fim.min(inicio.saturating_add(PEDACO_MAXIMO - 1));
            let comprimento = fim - inicio + 1;
            if e_head {
                return finalizar(
                    base(StatusCode::PARTIAL_CONTENT)
                        .header(header::CONTENT_TYPE, mime)
                        .header(header::ACCEPT_RANGES, "bytes")
                        .header(header::CACHE_CONTROL, cache)
                        .header(header::ETAG, etag.as_str())
                        .header(
                            header::CONTENT_RANGE,
                            format!("bytes {inicio}-{fim}/{tamanho}"),
                        )
                        .header(header::CONTENT_LENGTH, comprimento.to_string()),
                    Vec::new(),
                );
            }
            let Some(buffer) = ler_trecho(&mut handle, inicio, comprimento) else {
                return texto(StatusCode::INTERNAL_SERVER_ERROR, "Falha ao ler o arquivo");
            };
            finalizar(
                base(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_TYPE, mime)
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(header::CACHE_CONTROL, cache)
                    .header(header::ETAG, etag.as_str())
                    .header(
                        header::CONTENT_RANGE,
                        format!("bytes {inicio}-{fim}/{tamanho}"),
                    )
                    .header(header::CONTENT_LENGTH, comprimento.to_string()),
                buffer,
            )
        }
        None => {
            // Protege memória em PCs fracos: arquivos enormes sem Range devolvem primeiro bloco 206.
            if tamanho > LIMITE_LEITURA_INTEGRAL {
                let fim = PEDACO_MAXIMO - 1;
                let comprimento = fim + 1;
                if e_head {
                    return finalizar(
                        base(StatusCode::PARTIAL_CONTENT)
                            .header(header::CONTENT_TYPE, mime)
                            .header(header::ACCEPT_RANGES, "bytes")
                            .header(header::CACHE_CONTROL, cache)
                            .header(header::ETAG, etag.as_str())
                            .header(header::CONTENT_RANGE, format!("bytes 0-{fim}/{tamanho}"))
                            .header(header::CONTENT_LENGTH, comprimento.to_string()),
                        Vec::new(),
                    );
                }
                let Some(buffer) = ler_trecho(&mut handle, 0, comprimento) else {
                    return texto(StatusCode::INTERNAL_SERVER_ERROR, "Falha ao ler o arquivo");
                };
                return finalizar(
                    base(StatusCode::PARTIAL_CONTENT)
                        .header(header::CONTENT_TYPE, mime)
                        .header(header::ACCEPT_RANGES, "bytes")
                        .header(header::CACHE_CONTROL, cache)
                        .header(header::ETAG, etag.as_str())
                        .header(header::CONTENT_RANGE, format!("bytes 0-{fim}/{tamanho}"))
                        .header(header::CONTENT_LENGTH, comprimento.to_string()),
                    buffer,
                );
            }
            if e_head || tamanho == 0 {
                return finalizar(
                    base(StatusCode::OK)
                        .header(header::CONTENT_TYPE, mime)
                        .header(header::ACCEPT_RANGES, "bytes")
                        .header(header::CACHE_CONTROL, cache)
                        .header(header::ETAG, etag.as_str())
                        .header(header::CONTENT_LENGTH, tamanho.to_string()),
                    Vec::new(),
                );
            }
            let Ok(capacidade) = usize::try_from(tamanho) else {
                return texto(StatusCode::INTERNAL_SERVER_ERROR, "Arquivo muito grande");
            };
            let mut buffer = Vec::new();
            if buffer.try_reserve_exact(capacidade).is_err() {
                return texto(StatusCode::INTERNAL_SERVER_ERROR, "Memória insuficiente");
            }
            if handle.read_to_end(&mut buffer).is_err() {
                return texto(StatusCode::INTERNAL_SERVER_ERROR, "Falha ao ler o arquivo");
            }
            finalizar(
                base(StatusCode::OK)
                    .header(header::CONTENT_TYPE, mime)
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(header::CACHE_CONTROL, cache)
                    .header(header::ETAG, etag.as_str())
                    .header(header::CONTENT_LENGTH, buffer.len().to_string()),
                buffer,
            )
        }
    }
}

/// Evita revalidação IPC em cada troca de aba para mídias imutáveis por hash.
fn cache_disco(arquivo: &Path) -> &'static str {
    let Some(ext_os) = arquivo.extension() else {
        return "no-cache";
    };
    let Some(ext) = ext_os.to_str() else {
        return "no-cache";
    };
    let mut buf = [0u8; 16];
    let bytes = ext.as_bytes();
    if bytes.is_empty() || bytes.len() > buf.len() {
        return "no-cache";
    }
    for (i, &b) in bytes.iter().enumerate() {
        buf[i] = b.to_ascii_lowercase();
    }
    let e_midia = matches!(
        &buf[..bytes.len()],
        b"png"
            | b"jpg"
            | b"jpeg"
            | b"gif"
            | b"webp"
            | b"avif"
            | b"bmp"
            | b"svg"
            | b"woff"
            | b"woff2"
            | b"ttf"
            | b"otf"
            | b"mp4"
            | b"m4v"
            | b"webm"
            | b"mov"
            | b"ogg"
    );
    if !e_midia {
        return "no-cache";
    }
    // Arquivos em _media/<sha1>.<ext> ou images/<sha1>.<ext> são endereçados por conteúdo.
    let pasta = arquivo
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("");
    let stem = arquivo
        .file_stem()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    let e_hash = (pasta == "_media" || pasta == "images")
        && stem.len() == 40
        && stem.bytes().all(|b| b.is_ascii_hexdigit());
    if e_hash {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=86400"
    }
}

/// Lê exatamente `comprimento` bytes a partir de `inicio` sem zerar o buffer antes.
fn ler_trecho(handle: &mut fs::File, inicio: u64, comprimento: u64) -> Option<Vec<u8>> {
    let capacidade = usize::try_from(comprimento).ok()?;
    let mut buffer = Vec::new();
    buffer.try_reserve_exact(capacidade).ok()?;
    if inicio > 0 {
        handle.seek(SeekFrom::Start(inicio)).ok()?;
    }
    handle.by_ref().take(comprimento).read_to_end(&mut buffer).ok()?;
    if buffer.len() as u64 != comprimento {
        return None;
    }
    Some(buffer)
}

/// "bytes=inicio-fim" -> (inicio, fim) inclusivo.
fn ler_faixa(valor: &str, tamanho: u64) -> Option<Result<(u64, u64), ()>> {
    let especificacao = valor.trim().strip_prefix("bytes=")?;
    let primeira = especificacao.split(',').next()?.trim();
    let (a, b) = primeira.split_once('-')?;
    if tamanho == 0 {
        return Some(Err(()));
    }
    let (inicio, fim) = match (a.trim(), b.trim()) {
        ("", "") => return None,
        ("", sufixo) => {
            let n: u64 = sufixo.parse().ok()?;
            (tamanho.saturating_sub(n), tamanho - 1)
        }
        (i, "") => (i.parse().ok()?, tamanho - 1),
        (i, f) => (i.parse().ok()?, f.parse::<u64>().ok()?.min(tamanho - 1)),
    };
    if inicio > fim || inicio >= tamanho {
        return Some(Err(()));
    }
    Some(Ok((inicio, fim)))
}

fn mime_por_ext(ext: &[u8]) -> &'static str {
    match ext {
        b"html" | b"htm" => "text/html; charset=utf-8",
        b"js" | b"mjs" => "application/javascript; charset=utf-8",
        b"css" => "text/css; charset=utf-8",
        b"json" | b"webmanifest" => "application/json; charset=utf-8",
        b"svg" => "image/svg+xml",
        b"woff" => "font/woff",
        b"woff2" => "font/woff2",
        b"ttf" => "font/ttf",
        b"otf" => "font/otf",
        b"mp4" | b"m4v" => "video/mp4",
        b"webm" => "video/webm",
        b"ogv" | b"ogg" => "video/ogg",
        b"mov" => "video/quicktime",
        b"gif" => "image/gif",
        b"png" => "image/png",
        b"jpg" | b"jpeg" => "image/jpeg",
        b"webp" => "image/webp",
        b"bmp" => "image/bmp",
        b"avif" => "image/avif",
        b"ico" => "image/x-icon",
        b"txt" | b"md" => "text/plain; charset=utf-8",
        b"wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn tipo_mime(nome: &str) -> &'static str {
    let mut buf = [0u8; 16];
    extensao_ascii_lower(nome, &mut buf)
        .map(mime_por_ext)
        .unwrap_or("application/octet-stream")
}

fn tipo_mime_path(caminho: &Path) -> &'static str {
    let mut buf = [0u8; 16];
    caminho
        .extension()
        .and_then(|e| e.to_str())
        .and_then(|e| ext_para_lower(e, &mut buf))
        .map(mime_por_ext)
        .unwrap_or("application/octet-stream")
}

/// Tela mostrada só na primeira execução, enquanto os dados são copiados.
const PAGINA_PREPARO: &str = r#"<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Levita</title>
<style>
  *,*::before,*::after{box-sizing:border-box}
  html,body{margin:0;height:100%;background:linear-gradient(160deg,#f8fafc 0%,#f1f5f9 100%);color:#0f172a;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
  main{min-height:100%;display:flex;align-items:center;justify-content:center;padding:24px}
  .card{width:min(420px,100%);background:#ffffff;border:1px solid #e2e8f0;border-radius:24px;padding:36px 28px 32px;box-shadow:0 20px 50px rgba(15,23,42,.08);display:flex;flex-direction:column;align-items:center;text-align:center;gap:14px}
  .logo{width:84px;height:84px;border-radius:22px;background:#ffffff;border:1px solid #fee2e2;box-shadow:0 8px 22px rgba(153,0,0,.14);display:flex;align-items:center;justify-content:center;overflow:hidden;padding:10px}
  .logo img{width:100%;height:100%;object-fit:contain;display:block}
  .eyebrow{font-size:11px;font-weight:900;letter-spacing:.16em;text-transform:uppercase;color:#990000;margin-top:4px}
  h1{margin:0;font-size:28px;font-weight:900;letter-spacing:-.02em;color:#0f172a;line-height:1.1}
  p{margin:0;color:#475569;font-size:15px;line-height:1.45;max-width:32ch}
  .barra-wrap{width:100%;display:flex;flex-direction:column;gap:8px;margin-top:6px}
  .barra{width:100%;height:10px;border-radius:999px;background:#e2e8f0;overflow:hidden}
  .barra>div{height:100%;width:4%;min-width:12px;border-radius:999px;background:linear-gradient(90deg,#990000 0%,#dc2626 100%);transition:width .25s ease}
  .meta{display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:700;color:#64748b;font-variant-numeric:tabular-nums}
  .pct{color:#990000;font-weight:800}
  .erro{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;padding:10px 12px;border-radius:12px;font-size:13px;font-weight:600;width:100%}
</style>
</head>
<body>
<main>
  <section class="card" role="status" aria-live="polite">
    <div class="logo">
      <img src="/ui/levita_icone.png" alt="Levita" onerror="this.style.display='none'">
    </div>
    <span class="eyebrow">Sistema de Projeção</span>
    <h1>Levita</h1>
    <p id="msg">Preparando louvores, Bíblia e temas para o primeiro uso…</p>
    <div class="barra-wrap">
      <div class="barra"><div id="progresso"></div></div>
      <div class="meta">
        <span id="detalhe">Iniciando…</span>
        <span id="pct" class="pct">0%</span>
      </div>
    </div>
  </section>
</main>
<script>
  const msg = document.getElementById("msg");
  const barra = document.getElementById("progresso");
  const pct = document.getElementById("pct");
  const detalhe = document.getElementById("detalhe");
  async function verificar() {
    try {
      const estado = await (await fetch("/__preparando/estado", { cache: "no-store" })).json();
      if (estado.total > 0) {
        const valor = Math.min(100, Math.max(0, Math.round((estado.feitos / estado.total) * 100)));
        barra.style.width = Math.max(4, valor) + "%";
        pct.textContent = valor + "%";
        detalhe.textContent = estado.feitos + " de " + estado.total + " arquivos";
      }
      if (estado.erro) {
        msg.className = "erro";
        msg.textContent = "Não foi possível preparar os dados: " + estado.erro;
      }
      if (estado.pronto) {
        barra.style.width = "100%";
        pct.textContent = "100%";
        location.replace("/ui/index.html");
        return;
      }
    } catch (e) {}
    setTimeout(verificar, 300);
  }
  verificar();
</script>
</body>
</html>"#;
