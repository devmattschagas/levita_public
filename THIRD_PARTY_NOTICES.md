# Avisos de Terceiros e Escopo de Licenca (Third-Party Notices)

## Escopo da Licenca do Levita

A licenca **PolyForm Noncommercial 1.0.0** definida em `LICENSE` aplica-se exclusivamente ao codigo-fonte, scripts, temas padrao, arquivos de traducao (`locales/`) e ativos autorais do projeto **Levita**.

## Conteudo Importado pelo Usuario (Nao Coberto pela Licenca do Codigo)

Os arquivos abaixo nao fazem parte do codigo-fonte distribuido no repositorio publico e permanecem sob os direitos de seus respectivos autores, igrejas ou editoras:

- **Coletaneas e letras de louvores** (`louvores/`): arquivos `.pptx`, `.odp`, `.pdf` ou JSON importados por cada igreja.
- **Traducoes da Biblia** (`biblia/`): arquivos JSON de traducoes biblicas (como ACF, ARA, RVR1960, Synodal, KJV etc.) devem respeitar o licenciamento ou dominio publico de cada traducao.
- **Videos e imagens de fundo** (`videos/`): midias utilizadas no modo Levita+.
- **Faixas de Lingua de Sinais** (`acessibilidade/`): videos `.mp4`/`.webm` ou `.gif` gravados ou fornecidos por interpretes.

## Bibliotecas e Dependencias Open Source Utilizadas

O Levita utiliza bibliotecas open-source de terceiros sob suas respectivas licencas permissivas/open-source:

| Componente | Uso | Licenca |
|---|---|---|
| Tauri (e plugins fs/dialog) | Aplicativo nativo de PC e Android (WebView2 / WebKitGTK / Android WebView) | MIT / Apache-2.0 |
| pdf.js (Mozilla) | Importacao de arquivos PDF | Apache-2.0 |
| Tailwind CSS | Utilitarios de estilo CSS | MIT |
| Phosphor Icons | Icones vetoriais da interface | MIT |
| Imperial Script | Fonte cursiva para titulos e finais especiais | SIL Open Font License 1.1 (`ui/assets/fonts/ImperialScript-OFL.txt`) |
