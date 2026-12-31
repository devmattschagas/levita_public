# Proveniência e Proteção de Autoria (`PROVENANCE.md`)

Este documento registra a origem oficial e os identificadores **legítimos, transparentes e sem rastreamento** do projeto **Levita — Sistema de Projeção para Igrejas**.

## Identificação Oficial
- **Projeto:** Levita — Sistema de Projeção para Igrejas
- **Titular dos direitos autorais:** `devmattschagas` (`periodicos.chagas@gmail.com`)
- **Identificador de origem:** `br.levita.app`
- **Licença:** `PolyForm Noncommercial 1.0.0` + **Aditivo Anti-Monetização (sem vendas nem doações)** — veja [LICENSE](LICENSE)
- **Repositório oficial:** `https://github.com/devmattschagas/levita_public`

## Compromisso de Privacidade (LGPD)
O Levita **não contém** telemetria oculta, rastreamento de rede, envio automático de dados ou código espião (*phone-home*). Isso protege integralmente:
- a privacidade das igrejas e dos irmãos que operam a projeção;
- a conformidade com a **LGPD (Lei nº 13.709/2018)**;
- a confiança junto a antivírus (Windows Defender, Play Protect).

## Como a Autoria É Comprovada e Preservada
1. **Histórico Git assinado e cronológico** (`2025–2026`), registrando autoria exclusiva de `devmattschagas` e evolução técnica completa.
2. **Metadados públicos e estáveis de proveniência** presentes no código e nos pacotes oficiais (sem afetar o usuário e sem conexão com servidores externos):
   - `package.json` (`author`, `license`, `homepage`, `levitaProvenance`)
   - `ui/manifest.webmanifest` (`author`, `levita_origin`)
   - `src-tauri/src/lib.rs` (constante `LEVITA_ORIGIN_ID` e cabeçalho SPDX/copyright)
   - `src-tauri/tauri.conf.json` (`identifier: "br.levita.app"`, `publisher: "Projeto Levita"`)
3. **Hashes SHA-256 das Releases oficiais** publicados no GitHub.
4. **Licença explícita** proibindo vendas e doações em obras derivadas sem autorização por escrito.
