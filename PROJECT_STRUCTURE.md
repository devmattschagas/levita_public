# Levita - Estrutura do Projeto

O Levita usa uma base HTML/CSS/JS para PC e Android e gera os pacotes com
Tauri 2. O motor em `ui/motor/` implementa a API `window.pywebview.api` da
versão original no próprio WebView.

A versão Python original continua em `../levita-app` como referência.

## Interface e projeção

- `ui/js/touch.js` e `ui/touch.css` adaptam a navegação por toque. Em telas
  estreitas, a letra e o versículo têm uma leitura vertical. O botão com
  monitor alterna para a prévia. A saída no projetor conserva o tema.
- Editores e importação abrem em diálogos internos. A projeção no PC usa
  uma janela nativa por saída.
- `src-tauri/android/LevitaActivity.kt` usa DisplayManager e Presentation
  para saídas externas. No Android, o botão Voltar fecha o diálogo ativo
  e a projeção local aceita toques à esquerda e à direita.
- Na geração local, execute `node tools/preparar-android.mjs` após
  `npx tauri android init --ci` e antes de compilar o APK. O workflow já
  faz isso. A classe usa a integração de protocolo do Wry, que precisa ser
  verificada ao atualizar o Tauri.


- `ui/index.html`, `ui/js/app.js`, `ui/styles.css`: janela principal.
- `ui/paginas/`: `louvores/`, `biblia/`, `personalizado/`, `configuracoes/`.
- `ui/projection.html` + `ui/projection_templates/`: janela de projeção
  (`slide`, `levita`, `levita_plus`, `bible`). Nunca incluir `js/ui_scale.js` nela.
- `ui/editor_louvores.html`, `ui/editor_temas.html`, `ui/editor_personalizado.html`:
  editores; `ui/import_louvores.html`: importação.

## Motor (substitui `api/`, `core/` e `importers/` do Python)

Carregado por `<script src="motor/...">` em cada página, antes dos scripts da interface.

| Arquivo | Porte de | Papel |
|---|---|---|
| `motor/base.js` | `core/file_utils.py` | slug, normalização Unicode/cirílico, sha1/sha256, datas |
| `motor/fs.js` | — | acesso aos arquivos de dados (backend trocável: servidor de desenvolvimento ou Tauri) e URLs com `?v=` |
| `motor/fuzz.js` | rapidfuzz | pontuação aproximada da busca |
| `motor/zip.js` | zipfile | leitura de ZIP (PPTX, Bíblias em ZIP) |
| `motor/song_storage.js` | `importers/song_storage.py` | formato compacto `compact-slide` |
| `motor/compact_lyrics.js` | `importers/compact_lyrics.py` | formato compacto interno para slides de texto |
| `motor/louvor_search.js` | `core/louvor_search.py` | índice e busca de louvores (`louvores/.louvor_search_index.json`) |
| `motor/biblia.js` | `core/bible_utils.py` | traduções e importação de Bíblias |
| `motor/sinais.js` | `core/sign_pack_utils.py` | pacotes de língua de sinais |
| `motor/janelas.js` | parte de `api/app_api.py` | papéis das janelas, canal entre janelas (BroadcastChannel), plataforma do navegador |
| `motor/api.js` | `api/app_api.py` | os 69 métodos da API, com os mesmos nomes, argumentos e respostas |
| `motor/importadores.js` | `importers/louvores.py` | importação de PPTX, ODP, PDF (pdf.js) e partituras (MusicXML, MXL, ABC); carregado só quando usado |
| `motor/tauri.js` | `main.py`, `display_utils.py`, `window_utils.py` | plataforma Tauri (janelas nativas, monitores, arquivos) |
| `motor/ponte.js` | pywebview | instala `window.pywebview.api` e dispara `pywebviewready` |

A janela principal guarda o estado do programa (ajustes, janelas abertas, slide
projetado). As outras janelas executam localmente o que é leitura/escrita de
arquivos e pedem à principal, por RPC via eventos do Tauri no PC ou BroadcastChannel no Android e navegador, o que é estado.

## Dados

- `louvores/`, `biblia/`, `templates/`, `personalizado/`, `videos/`,
  `acessibilidade/`, `locales/`: mesmos formatos do original (compatíveis nos dois sentidos).
- `config/settings.json`: ajustes (antes em `~/.levita/settings.json`).

## Desenvolvimento

```bash
source ../levita-dev/ativar.sh
node tools/testar-motor.mjs        # Motor, importação, busca e segurança
node tools/testar-fluxos.mjs       # Node 22 e Chromium, dados temporários
node tools/testar-celular.mjs      # Toque emulado, editores e projeção com cópias temporárias
node tools/dev-server.mjs          # http://127.0.0.1:42117/ui/index.html
node tools/cdp-shot.mjs <url> <captura.png> [--eval "js"] [--shot-window projection.html out.png]
```

`tools/dev-server.mjs` faz o papel do `core/local_server.py`: origem loopback
única, streaming com HTTP 206 e uma API de arquivos (`/__fs/...`) usada pelo motor.
