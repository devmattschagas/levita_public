# Pacotes de Sinais Offline (`app/acessibilidade/packs/`)

Cada subpasta representa uma língua de sinais identificada por código ISO 639-3 (ex.: `bzs` para Libras, `ase` para ASL, `ssp` para LSE, `rsl` para RSL).

## Estrutura de um pacote

```text
packs/<pack_id>/
  pack.json        # Metadados: id, name, nativeName, iso, spokenLanguages, description
  glossary.json    # phrases associa um trecho completo a uma sequência de sinais cadastrados
  signs/           # Sinais por token em MAIÚSCULAS (ex.: DEUS.pose.json ou DEUS.mp4)
  alphabet/        # Acervo legado de datilologia, fora da reprodução automática
```

## Prioridade de mídia (Clipes humanos > Poses 2D)

Quando um mesmo token possuir tanto um clipe gravado (`.mp4`, `.webm`, `.gif`) quanto uma animação `.pose.json` dentro de `signs/`, o Levita prioriza automaticamente o clipe (`video` > `gif` > `pose`).

Para uma frase completa, use um arquivo em `signs/` com a chave da frase em maiúsculas e separada por sublinhados, ou cadastre a frase em `phrases` com todas as glosas na ordem de reprodução. A glosa salva no slide vale quando o slide inteiro está sendo exibido. No Levita+, cadastre cada frase projetada em `phrases` quando o slide estiver dividido em vários passos. Sem uma sequência completa, o modo de louvor usa o vocabulário disponível reconhecido na letra, que continua visível por inteiro.

`wordForms` associa formas escritas a glosas do próprio pacote para o reconhecimento durante a reprodução dos louvores. Por exemplo, `cantarei` aponta para `CANTAR`. O título da capa usa o mesmo pacote e pode ter um sinal cadastrado diretamente em `signs/`.

## Formato `.pose.json` (version 1)

Coordenadas normalizadas `[0..1]` para renderização leve em Canvas 2D na CPU:

Use `lHandAngle` e `rHandAngle` opcionalmente para orientar cada mão em graus, com `0` para cima e rotação positiva no sentido horário. Sem o campo, a orientação acompanha o antebraço.

```json
{
  "version": 1,
  "token": "DEUS",
  "durationMs": 900,
  "expression": "reverence",
  "frames": [
    {
      "t": 0.0,
      "head": [0.5, 0.19],
      "neck": [0.5, 0.31],
      "lShoulder": [0.36, 0.36],
      "rShoulder": [0.64, 0.36],
      "lElbow": [0.31, 0.50],
      "rElbow": [0.69, 0.44],
      "lWrist": [0.37, 0.53],
      "rWrist": [0.57, 0.24],
      "lHandShape": "rest",
      "rHandShape": "point"
    }
  ]
}
```
