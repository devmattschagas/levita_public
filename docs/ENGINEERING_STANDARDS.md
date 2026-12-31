# Padrões de Engenharia do Levita

O código do Levita segue duas filosofias complementares:
- **NASA / JPL Power of Ten** (segurança, previsibilidade, limites rígidos, zero crashes em hardware modesto);
- **Zen of Python** (clareza, simplicidade, explícito sobre implícito, uma única forma óbvia de fazer).

---

## Regras NASA Power of Ten aplicadas ao Levita

| Regra | Aplicação no Rust (`src-tauri/`) e JavaScript (`ui/motor/`, `ui/js/`) |
|---|---|
| **1. Fluxo de controle simples** | Zero `eval`/`new Function`; cópia de diretórios iterativa (`copiar_pasta_iterativo`); profundidade limitada em `deepMerge`, `hasDataImage` e resolução de caminhos (`MAX_PROFUNDIDADE_CAMINHO = 32`). |
| **2. Limite superior fixo em laços e esperas** | Timeout obrigatório no `soffice` (60s), `FutureTask.get(5s)` no Android, busca binária limitada (8 passos) no ajuste de fonte mobile, `MAX_ENTRIES = 4096` no leitor ZIP. |
| **3. Recursos e memória limitados** | Pool fixo de 6 threads no protocolo `levita://` (sem thread por requisição), mapas limitados (`Escolhidos <= 512`, `picked <= 256`, `jsonCache <= 512`, `searchCache <= 384`, `producerPeers <= 8`), proteção anti-ZIP-bomb (64 MB/entrada, 256 MB/arquivo), leitura integral limitada a 64 MB. |
| **4. Funções coesas** | Novos módulos e refatorações decompostos em funções curtas com responsabilidade única. |
| **5. Invariantes defensivos** | Contenção estrita de caminhos contra traversal (`..`, `:`, `\0`, symlinks via `canonicalize`), bloqueio de exclusão de pastas raiz, allowlist de janelas `/ui/*.html`, sanitização de URLs (`javascript:`, `vbscript:`, `data:text/html`) e guarda contra poluição de protótipo (`__proto__`, `constructor`, `prototype`). |
| **6. Escopo mínimo** | `"use strict"`, `const`/`let`, fonte única de verdade em `LevitaShared` e `LevitaMotor.util`. |
| **7. Verificação de todos os retornos** | Zero `.unwrap()` em caminhos de runtime do Rust (`dados.rs`, `protocolo.rs`, `janelas.rs`); respostas HTTP e mutexes tratados com fallback seguro. |
| **8. Metaprogramação mínima** | Sem geração dinâmica de código; CSP estrita em `src-tauri/tauri.conf.json`. |
| **9. Acesso seguro a dados** | Validação de índices e limites antes de leituras `DataView` em ZIPs; `Object.prototype.hasOwnProperty.call` em mapas de dicionário. |
| **10. Verificação automatizada rigorosa** | Suíte `tools/testar-motor.mjs` (segurança, invariantes, desempenho) + `tools/testar-fluxos.mjs` (E2E completo em navegador real) + zero warnings no build Rust. |

---

## Princípios Zen of Python aplicados

- **Simples é melhor que complexo:** prévia embutida (`projection.html`) carrega apenas o renderizador, dispensando o motor completo (~350 KB) quando não é janela ao vivo.
- **Explícito é melhor que implícito:** CORS restrito à própria origem, allowlist explícita de rotas de janela, limites nomeados em constantes no topo de cada arquivo.
- **Legibilidade conta:** nomes claros, comentários explicando o *porquê*, separação limpa entre motor (`ui/motor/`), casca nativa (`src-tauri/`) e interface (`ui/`).
- **Erros nunca devem passar silenciosamente** (exceto quando explicitamente silenciados e documentados).
