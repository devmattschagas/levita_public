<div align="center">
  <img src="docs/assets/icone.png" alt="Logo do Levita" width="112" height="112" />
  <h1>Levita</h1>
  <p><strong>Sistema de Projeção para Igrejas — Versão Oficial 1.0.0</strong></p>
  <p>Leve • Intuitivo • Portátil • Acessível • 100% Gratuito • Offline</p>
  <p>
    <a href="LICENSE"><img alt="Licença" src="https://img.shields.io/badge/licença-PolyForm%20NC%20%2B%20Sem%20Doações-990000" /></a>
    <img alt="Versão" src="https://img.shields.io/badge/versão-1.0.0-0f172a" />
    <img alt="Plataformas" src="https://img.shields.io/badge/plataformas-Windows%20%7C%20Linux%20%7C%20Android-1e3a5f" />
    <img alt="Privacidade" src="https://img.shields.io/badge/telemetria-zero-15803d" />
  </p>
</div>

---

## 1. O que é o Levita?

O Levita é um sistema de projeção com foco em igrejas, a fim de facilitar a vida dos irmãos que apresentam dificuldade em projeção. O foco do Levita é ser leve, intuitivo e portátil. Ele foi baseado na minha experiência como membro responsável pela projeção, onde vi igrejas que dispunham de poucos recursos e tinham dificuldade de operar.

O Levita também foi feito com foco em acessibilidade e legibilidade, a fim de transmitir uma experiência positiva e confortável. Ele também foi feito com o foco de ser legível e customizável: irmãos podem implementar melhorias livremente pois seu objetivo é que ele seja um bem comum aos irmãos, uma bênção para que irmãos capacitados possam contribuir com base em suas próprias realidades e experiências, atuando de maneira descentralizada e uniforme.

**Linguagens e tecnologias usadas no desenvolvimento do Levita:** **JavaScript (ES2022+)**, **HTML5**, **CSS3 / Tailwind CSS**, **Rust** (com **Tauri v2** para desktop e mobile), **Kotlin** (integração de segunda tela HDMI no Android), além de **Node.js** e **Python** nos scripts de automação e testes.

O Levita foi um sistema idealizado com carinho para os irmãos ao longo de dois anos em que eu estive desenvolvendo ele em meu computador, com o mesmo propósito e o mesmo visual, buscando sempre ser o mais leve e eficiente, além de procurar transmitir recursos que hoje em dia não se encontram em outros programas de projeção. Como criador, meu próximo objetivo é incluir/finalizar os recursos de acessibilidade, para que nossos irmãos surdos possam ver os louvores em Libras e em igrejas que não tenham irmãos treinados em Libras eles consigam se sentir um pouco incluídos, enquanto os irmãos aprendem juntamente da projeção.

Sei que meu trabalho não foi em vão no Senhor, mas desejo que ele não tenha sido em vão para os irmãos também, e que possam estar divulgando, participando e encontrando utilidade.

**A Paz do Senhor Jesus, Amém!**

<p align="center">
  <img src="docs/assets/tela_principal.png" alt="Tela principal do Levita" width="760" />
</p>

---

## 2. Como Instalar no seu Aparelho

> Escolha abaixo o botão correspondente ao seu aparelho (versão oficial **`v1.0.0`**):

| Aparelho | Link direto de download |
| --- | --- |
| **Windows (10 / 11)** | [**Instalar para o Windows**](https://github.com/devmattschagas/levita_public/releases/download/v1.0.0/Levita_1.0.0_x64-setup.exe) (`Levita_1.0.0_x64-setup.exe`) |
| **Linux (Ubuntu/Debian `.deb`)** | [**Instalar para o Linux (.deb)**](https://github.com/devmattschagas/levita_public/releases/download/v1.0.0/Levita_1.0.0_amd64.deb) (`Levita_1.0.0_amd64.deb`) |
| **Linux (Portátil `.AppImage`)** | [**Instalar para o Linux (.AppImage)**](https://github.com/devmattschagas/levita_public/releases/download/v1.0.0/Levita_1.0.0_amd64.AppImage) (`Levita_1.0.0_amd64.AppImage`) |
| **Android (Celular / Tablet)** | [**Instalar para o Android**](https://github.com/devmattschagas/levita_public/releases/download/v1.0.0/Levita_v1.0.0_android.apk) (`Levita_v1.0.0_android.apk`) |

### Passo a passo — Windows
1. Clique em **Instalar para o Windows** acima e aguarde o download terminar (pasta *Downloads*).
2. Dê dois cliques em `Levita_1.0.0_x64-setup.exe`.
3. Se aparecer a tela azul *"O Windows protegeu o seu computador"*, clique em **`Mais informações`** → **`Executar assim mesmo`** *(isso acontece apenas porque o app ainda está em processo de publicação gratuita na Microsoft Store)*.
4. Escolha **Apenas para mim** ou **Para todos os usuários** e avance até concluir.
5. Na primeira abertura, aguarde a barra de preparo dos arquivos terminar — depois disso o Levita abre em segundos.

### Passo a passo — Android (Celular / Tablet)
1. Toque em **Instalar para o Android** acima.
2. Quando concluir, toque no arquivo baixado (`Levita_v1.0.0_android.apk`).
3. Se o sistema pedir permissão para fontes externas, toque em **`Configurações`** → ative **`Permitir desta fonte`** → volte e toque em **`Instalar`**.
4. Se o Google Play Protect perguntar, toque em **`Mais detalhes`** → **`Instalar mesmo assim`**.
5. Na primeira abertura, aguarde alguns segundos enquanto os dados são preparados.

### Passo a passo — Linux
- **`.deb` (Ubuntu/Debian):** `sudo dpkg -i Levita_1.0.0_amd64.deb` (ou dê dois cliques no gerenciador de arquivos).
- **`.AppImage` (qualquer distribuição):** dê permissão de execução (`chmod +x Levita_1.0.0_amd64.AppImage`) e execute.

<p align="center">
  <img src="docs/assets/importar_louvores.png" alt="Tela de importação de louvores e partituras" width="700" />
</p>

> **Formatos suportados na v1.0.0:** `.pptx`, `.odp`, `.pdf`, `.musicxml`, `.mxl` e `.abc`.

---

## 3. Instruções de como usar o Levita (Manual Rápido)

### Tela principal e projeção
1. **Pesquise** qualquer louvor por número, título ou trecho da letra na barra superior.
2. **Monte a Fila** do culto clicando nos louvores desejados (ou arraste para reordenar).
3. Clique em **`Projetar`** (botão vermelho no canto superior direito) para abrir a janela de projeção 16:9 no projetor/HDMI.
4. Use as setas do teclado (ou toque à esquerda/direita no celular) para trocar os slides.
5. Alterne entre **Louvores**, **Bíblia** e **Personalizado** pelo menu lateral esquerdo sem interromper o culto.

### Criar e editar louvores sem complicação
- **Botão `Novo louvor`:** informe o **Título** *(aparece no topo e na busca — não vira letra)*, escolha o **Fundo inicial** e cole a letra separando cada slide com **1 linha em branco**.
- **Etiquetas claras no editor:** toda caixa de texto mostra uma etiqueta discreta — **`TÍTULO`** (âmbar), **`LETRA`** (azul) ou **`MARCADOR`** (vermelho) — **invisíveis na projeção**, para você nunca confundir título com verso cantado.
- **Botão `Letra` na barra superior:** cola ou reescreve a letra inteira em segundos.
- **Botão `Fundo` na barra superior:** aplica um template pronto, cor ou imagem em **um slide**, no **louvor inteiro** ou em **toda a coleção** em 1 clique — e todo **Novo slide** herda automaticamente o fundo do slide atual.
- **No celular e tablet:** use os botões de **zoom (100%–300%)**, **Mover tela**, **Mais espaço** e as gavetas retráteis estilo Canva.

<p align="center">
  <img src="docs/assets/editor_louvores.png" alt="Editor de Louvores com etiquetas TÍTULO e LETRA" width="48%" />
  <img src="docs/assets/editor_fundo.png" alt="Modal Fundo e Template em lote" width="48%" />
</p>
<p align="center">
  <img src="docs/assets/editor_novo_louvor.png" alt="Criador guiado de Novo Louvor" width="58%" />
  <img src="docs/assets/celular_fundo.png" alt="Fundo e Template no celular" width="24%" />
</p>

### Importar louvores e partituras
1. Vá em **Configurações → Importar louvores** (ou abra o diálogo de importação).
2. Selecione arquivos **`.pptx`**, **`.odp`**, **`.pdf`**, **`.musicxml`**, **`.mxl`** ou **`.abc`**.
3. Escolha o modo: **Coletânea** (separa vários louvores automaticamente), **Arquivo** (um louvor por arquivo) ou **Partitura** (extrai a letra e avisa quando há sinais de retorno como `|: :|`, casas `1./2.`, `D.S.`, `D.C.`, `Coda` e `Fine`).

---

## 4. Como customizar o Levita

### Onde ficam as pastas do Levita
| O quê | Onde fica |
| --- | --- |
| **Programa instalado (somente leitura)** | Pasta escolhida no instalador (ex.: `C:\Program Files\Levita\` ou `%LOCALAPPDATA%\Programs\Levita\`) |
| **Dados no Windows** | `%LOCALAPPDATA%\br.levita.app\dados\` |
| **Dados no Linux** | `~/.local/share/br.levita.app/dados/` |
| **Subpastas de dados** | `louvores/`, `templates/`, `personalizado/`, `videos/`, `acessibilidade/`, `locales/`, `biblia/`, `config/` |

### Como personalizar sem mexer no código-fonte
- **Temas e fundos:** crie ou edite pastas em `templates/` (cada tema possui `template.json`, `theme.css` e `images/`).
- **Cores e estilo da interface:** edite `config/custom.css` (veja [CUSTOMIZACAO.md](CUSTOMIZACAO.md)).
- **Traduções:** edite ou adicione arquivos em `locales/` (`pt-BR.json`, `en.json`, `es.json`, `ru.json`).

### Como contribuir no código-fonte
- `ui/` — interface HTML/CSS/JS, editores e janela de projeção (`ui/projection.html`).
- `ui/motor/` — motor local (arquivos, busca, importação de formatos abertos, Bíblia, sinais).
- `ui/paginas/` — seções principais (`louvores/`, `biblia/`, `personalizado/`, `configuracoes/`).
- `src-tauri/` — casca nativa Rust/Tauri v2 e integração Android (`src-tauri/android/`).
- Veja a arquitetura completa em [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md) e os padrões de engenharia em [docs/ENGINEERING_STANDARDS.md](docs/ENGINEERING_STANDARDS.md).

```bash
npm install
npm run test:motor
npm run test:fluxos
npm run test:celular
```

---

## 5. Licença, Autoria e Proteção contra Monetização

Essas licenças foram colocadas com o objetivo de limitar certos usos que considero incorretos para o Levita, pois ele é um bem que eu considero público/da Igreja, mas ainda assim é necessário ter alguém responsável e nisso eu assumo a responsabilidade de cobrar para que irmãos não venham a lucrar injustamente com algo que pertence à comunidade, pois não desenvolvi o Levita visando uma compensação financeira de nenhuma forma, pois acredito que:

> **“De graça recebestes, de graça dai.”** — *Mateus 10:8*

O Senhor me deu conhecimento, e eu me vi impelido a usar esse conhecimento a favor da Igreja, e não quero que esse conhecimento seja usado para beneficiar a outrem e excluir a Igreja.

### Resumo jurídico ([LICENSE](LICENSE))
- **Base:** `PolyForm Noncommercial License 1.0.0` + **Aditivo Complementar Anti-Monetização** (amparado pela **Lei nº 9.609/1998** e **Lei nº 9.610/1998** do Brasil).
- ✅ **Permitido:** uso gratuito em igrejas, ministérios, escolas e uso pessoal; estudo, tradução, adaptação e compartilhamento gratuito mantendo esta licença e os créditos.
- ❌ **Proibido:** venda, assinatura, licença paga, SaaS pago **e solicitação ou recebimento de doações, vaquinhas, Pix, financiamento coletivo ou patrocínios** vinculados ao Levita ou a qualquer obra modificada/derivada sem autorização expressa por escrito do autor.
- 🔒 **Proveniência e bibliotecas:** veja [PROVENANCE.md](PROVENANCE.md) e [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## 6. Termos de Uso e Privacidade

1. **Fornecimento "no estado em que se encontra" (AS IS):** o Levita é disponibilizado gratuitamente, sem garantias expressas ou implícitas de disponibilidade ou adequação a um fim específico. Recomenda-se sempre manter backup das suas apresentações antes de cultos e eventos.
2. **Privacidade total (LGPD — Lei nº 13.709/2018):** o Levita funciona localmente no seu aparelho, **não coleta dados pessoais**, **não exibe anúncios** e **não envia telemetria oculta** para nenhum servidor externo.
3. **Responsabilidade sobre conteúdo importado:** coletâneas, letras de louvores, traduções bíblicas, vídeos e mídias de Libras importadas por cada igreja permanecem de responsabilidade exclusiva de quem os importa e sob os direitos de seus respectivos autores e editoras.
4. **Conformidade legal:** o uso comercial ou monetização por doações de cópias/derivados viola os termos da [LICENSE](LICENSE).

---

## 7. Informações para Contato

<div align="center">
  <blockquote>
    <h2>“De graça recebestes, de graça dai.”</h2>
    <p><em>Mateus 10:8</em></p>
  </blockquote>
  <p>
    <strong>Autor responsável pelo projeto:</strong> Matheus das Chagas Santos<br />
    <strong>E-mail de contato:</strong> <a href="mailto:santos.matheuschagas@gmail.com">santos.matheuschagas@gmail.com</a><br />
    <strong>Igreja:</strong> Igreja Cristã Maranata - Araçás 2<br />
    <strong>Pastor Responsável pela Igreja:</strong> Reinaldo Reis<br />
    <em>Estou à disposição para responder ao presbitério.</em>
  </p>
</div>
