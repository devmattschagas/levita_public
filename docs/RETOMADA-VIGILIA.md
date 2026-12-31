# Retomada da vigília de 30/12/2026

Ponto de retomada na branch `correcao/vigilia-2026-12-30`, baseada em `perf/ultra-leve` no commit `056d0f7`. O trabalho parou a pedido do usuário para preservar o limite de uso. A revisão independente Goldfish do EGM Lite e a homologação em telão continuam pendentes. Nenhuma alteração na main. Não sobrescrever arquivos da igreja durante os testes.

## O que entrou

- Importação com leitura do índice do PPTX, verificação de imagens e recuperação das divisões indevidas da edição 2027. Abertura de arquivos antigos com tratamento específico para a edição conhecida.
- BIS posicionado a partir das chaves e expansão no Levita+. No editor, selecionar os versos e usar Elementos → BIS. Conferir as linhas de início e fim e a contagem. No louvor 81, slide 266 do PPTX, o BIS deve repetir somente as linhas 5 e 6. No 407, slide 1602, o 3X acompanha o último verso.
- Fonte do título do Levita+, contorno mais fino do coro, aplicação de temas em slides editados no Levita e alinhamento de indicações [H] e [M].
- Estado compartilhado da projeção em Louvores e Bíblia. Abrir outra área mantém a saída. A transferência precisa ser explícita. Trechos, recortes e séries bíblicas em ordem, salvos localmente por tradução.

## Evidência e próximos passos

1. A reimportação da coletânea oficial de 2027, SHA-1 `72639da4d7fe4619d493051331e0bd89cb195340`, produziu 754 louvores e 3.051 slides de louvores. Antes do último ajuste de 3X, a conferência de textos normalizados, ordem e imagens passou. Repetir em pasta de teste com `python3 tools/conferir-coletanea.py CAMINHO_PPTX PASTA_IMPORTADA`. O comparador não valida a interpretação musical de todas as chaves.
2. Usar Node 22 e Chrome. No último ajuste passou `node tools/testar-motor.mjs`, com 316 marcadores em 298 slides. Reexecutar `node tools/testar-fluxos.mjs`, `node tools/testar-celular.mjs` e `node tools/testar-vigilia.mjs` após o ajuste. Os três passaram localmente na etapa anterior.
3. Verificar o último commit em GitHub Actions → Verificar Levita. No run 52830844711 o Linux passou. O Windows acusou sobreposição em versos animados no modo Slide. O ajuste de espaçamento em ui/motor/song_storage.js aguarda confirmação. Conferir também o emulador Android 14. Esses testes de navegador não cobrem uma segunda tela física.
4. Fazer a revisão Goldfish em contexto limpo do diff desde 056d0f7, corrigir achados e repetir testes. Conferir no telão o 81 até a segunda execução do BIS no Levita+, o 407, a troca de tema após salvar, o coro em fundo claro e a troca Louvores/Bíblia com congelamento e série salva. Preservar uma cópia da biblioteca antes de reimportar.
5. Após validação, o workflow compilar.yml com plataformas=todas gera os instaladores. Nenhum instalador deste ponto foi homologado. Para o culto, manter a apresentação original disponível como reserva.
