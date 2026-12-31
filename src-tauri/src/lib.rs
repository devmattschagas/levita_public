//! Levita — casca Tauri.
//! SPDX-License-Identifier: LicenseRef-Levita-PolyForm-NC-NoMonetization-1.0
//! Copyright (c) 2025-2026 devmattschagas (Projeto Levita). Uso gratuito sem vendas nem doações.
//!
//! O "backend" do Levita é o motor em JavaScript (ui/motor/), que roda dentro
//! do WebView. Esta parte em Rust só oferece o que o navegador não tem:
//! a pasta de dados, o protocolo levita:// (servidor local do original),
//! janelas nativas, monitores e seleção de arquivos.
//!
//! Disciplina NASA Power of Ten:
//! - Pool fixo de threads (sem criação ilimitada de threads por requisição).
//! - Sem panics em caminhos de runtime (tratamento explícito de erros).

/// Identificador estático de proveniência (sem telemetria, sem envio de rede).
#[allow(dead_code)]
pub const LEVITA_ORIGIN_ID: &str = "br.levita.app|Projeto Levita|2025-2026|PolyForm-NC-1.0.0+NoDonations";

mod dados;
mod janelas;
mod protocolo;

use std::sync::{mpsc, Arc, Mutex};
use std::thread;

use tauri::{Emitter, Manager, WindowEvent};

/// Número fixo de workers para servir requisições do protocolo `levita://`.
/// Evita explosão de threads em PCs fracos e celulares (NASA Rule 3).
const POOL_WORKERS: usize = 10;
/// Capacidade máxima da fila de requisições pendentes no protocolo.
const POOL_CAPACIDADE: usize = 256;

type Tarefa = Box<dyn FnOnce() + Send + 'static>;

struct PoolProtocolo {
    envio: mpsc::SyncSender<Tarefa>,
}

impl PoolProtocolo {
    fn novo() -> Self {
        let (envio, recepcao) = mpsc::sync_channel::<Tarefa>(POOL_CAPACIDADE);
        let fila = Arc::new(Mutex::new(recepcao));
        for indice in 0..POOL_WORKERS {
            let fila_worker = Arc::clone(&fila);
            let _ = thread::Builder::new()
                .name(format!("levita-proto-{indice}"))
                .spawn(move || loop {
                    let tarefa = match fila_worker.lock() {
                        Ok(guard) => guard.recv(),
                        Err(_) => break,
                    };
                    match tarefa {
                        Ok(executar) => executar(),
                        Err(_) => break,
                    }
                });
        }
        Self { envio }
    }

    fn executar(&self, tarefa: Tarefa) {
        if let Err(mpsc::TrySendError::Full(pendente)) = self.envio.try_send(tarefa) {
            // Fila cheia: executa de forma síncrona em vez de descartar ou criar thread ilimitada.
            pendente();
        }
    }
}

pub struct Estado {
    pub dados: Arc<dados::Dados>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let pool = Arc::new(PoolProtocolo::novo());
    let pool_proto = Arc::clone(&pool);

    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(janelas::Escolhidos::default())
        .register_asynchronous_uri_scheme_protocol(
            protocolo::ESQUEMA,
            move |contexto, pedido, resposta| {
                let app = contexto.app_handle().clone();
                pool_proto.executar(Box::new(move || {
                    resposta.respond(protocolo::responder(&app, pedido));
                }));
            },
        )
        .invoke_handler(tauri::generate_handler![
            dados::fs_escrever,
            dados::fs_criar_pasta,
            dados::fs_remover,
            dados::fs_renomear,
            dados::pasta_dos_dados,
            janelas::monitores,
            janelas::abrir_janela,
            janelas::fechar_janela,
            janelas::focar_janela,
            janelas::janelas_abertas,
            janelas::escolher_arquivos,
            janelas::ler_escolhido,
            janelas::converter_odp,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let dados = Arc::new(dados::Dados::novo(&handle)?);
            app.manage(Estado {
                dados: dados.clone(),
            });

            if !dados.pronto() {
                let handle = handle.clone();
                let dados = dados.clone();
                let _ = thread::Builder::new()
                    .name("levita-semente".into())
                    .spawn(move || {
                        let resultado = dados::instalar_dados(&handle, &dados);
                        if let Ok(mut preparo) = dados.preparo.lock() {
                            if let Err(erro) = resultado {
                                eprintln!("[Levita] falha ao preparar os dados: {erro}");
                                preparo.erro = erro;
                            }
                            preparo.pronto = true;
                        }
                    });
            }

            let inicio = if dados.pronto() {
                "/ui/index.html"
            } else {
                "/__preparando"
            };
            #[allow(unused_mut)]
            let mut construtor =
                tauri::WebviewWindowBuilder::new(app, "main", protocolo::url_app(inicio))
                    .use_https_scheme(true);
            #[cfg(desktop)]
            {
                let (largura, altura, min_l, min_a) = janelas::geometria_principal(&handle);
                construtor = construtor
                    .title("Levita - Sistema de Projeção")
                    .inner_size(largura, altura)
                    .min_inner_size(min_l, min_a)
                    .center();
            }
            construtor.build()?;
            Ok(())
        })
        .on_window_event(|janela, evento| {
            if let WindowEvent::Destroyed = evento {
                let label = janela.label();
                let app = janela.app_handle();
                let _ = app.emit("levita-janela-fechada", label);
                // Fechar a janela principal encerra o Levita, como no original.
                if label == "main" {
                    app.exit(0);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o Levita");
}
