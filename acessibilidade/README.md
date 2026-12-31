# Acessibilidade — Língua de Sinais (Pacotes Offline, MP4 / WebM / GIF e Câmera ao Vivo)

O Levita suporta **qualquer língua de sinais** (Libras, ASL, LSE, RSL etc.) 100% offline, em quatro modos configuráveis em **Ajustes → Língua de Sinais**:

1. **Híbrido (Automático):** Usa a câmera ao vivo do intérprete quando ativa, a faixa pré-gravada quando disponível ou o **Pacote de Sinais Offline**.
2. **Pacote de Sinais Offline (`packs/`):** Cada pasta reúne sinais e glosas de uma língua. Nos louvores sem uma sequência completa, o quadro reproduz os sinais disponíveis em ordem enquanto a letra permanece na tela. Quando nenhum sinal está disponível, o trecho permanece em texto. As poses que acompanham o Levita são experimentais. Veja [packs/README.md](packs/README.md).
3. **Faixas Pré-gravadas (MP4 / WebM / GIF):** Coloque uma pasta por louvor (ou capítulo/livro da Bíblia) contendo arquivos numerados em ordem:

```text
app/acessibilidade/
  packs/
    bzs/ ...
  Como A Flor Do Campo/
    01.mp4
    02.mp4
    03.webm
    04.gif
```

> **Dica de portabilidade:** Vídeos **WebM (VP8/VP9)** ou **MP4 (H.264)** rodam com controle real de velocidade (`playbackRate`), pausa e reinício instantâneos no Windows e no Linux.

4. **Câmera ao Vivo do Intérprete:** Conecte uma Webcam, placa de captura ou **OBS Virtual Camera** e escolha entre exibir no canto da projeção (*Picture-in-Picture*) ou em um **Monitor Dedicado de Língua de Sinais**.
