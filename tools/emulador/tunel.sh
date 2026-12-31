#!/usr/bin/env bash
# Abre o túnel público para o controle (tools/emulador/controle.mjs) e só
# publica o sessao.txt depois de alcançar o controle pela URL pública.
# Tenta o cloudflared (versão fixa) e, se falhar, o localhost.run (SSH).
# Uso: tunel.sh abrir | vigiar <minutos>
set -uo pipefail
TOKEN_ARQ=/tmp/levita-token
CLOUDFLARED_VERSAO=2024.12.2

responde() {
  [ "$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H "x-token: $(cat $TOKEN_ARQ)" "$1/console")" = 200 ]
}

esperar_url() { # $1 = regex da URL no tunel.log
  local url=""
  for _ in $(seq 45); do
    url=$(grep -oE "$1" tunel.log | grep -v '//api\.' | head -n1 || true)
    [ -n "$url" ] && break
    sleep 2
  done
  [ -n "$url" ] || return 1
  for _ in $(seq 30); do
    if responde "$url"; then
      printf 'URL=%s\nTOKEN=%s\n' "$url" "$(cat $TOKEN_ARQ)" > sessao.txt
      echo "$url" > /tmp/levita-url
      return 0
    fi
    sleep 4
  done
  echo "URL $url não respondeu."
  return 1
}

cloudflared() {
  [ -x ./cloudflared ] || { curl -sSL -o cloudflared "https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSAO/cloudflared-linux-amd64" && chmod +x cloudflared; }
  : > tunel.log
  nohup ./cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:8787 >> tunel.log 2>&1 &
  echo $! > /tmp/levita-tunel-pid
  esperar_url 'https://[a-z0-9-]+\.trycloudflare\.com'
}

localhostrun() {
  : > tunel.log
  nohup ssh -n -T -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ServerAliveInterval=30 \
    -R 80:127.0.0.1:8787 nokey@localhost.run >> tunel.log 2>&1 &
  echo $! > /tmp/levita-tunel-pid
  esperar_url 'https://[a-z0-9-]+\.lhr\.life'
}

case "${1:-}" in
  abrir)
    openssl rand -hex 24 > "$TOKEN_ARQ"
    LEVITA_TOKEN="$(cat $TOKEN_ARQ)" nohup node tools/emulador/controle.mjs > controle.log 2>&1 &
    sleep 2
    for servico in cloudflared localhostrun cloudflared localhostrun; do
      if "$servico"; then echo "Túnel pronto ($servico)."; exit 0; fi
      echo "Falhou: $servico"; tail -n 15 tunel.log
      kill "$(cat /tmp/levita-tunel-pid 2>/dev/null)" 2>/dev/null || true
    done
    exit 1
    ;;
  vigiar)
    fim=$(( $(date +%s) + ${2:-90} * 60 ))
    falhas=0
    while [ ! -f /tmp/levita-fim ] && [ "$(date +%s)" -lt "$fim" ]; do
      sleep 30
      if responde "$(cat /tmp/levita-url)"; then falhas=0; else falhas=$((falhas + 1)); echo "$(date +%T) túnel sem resposta"; fi
      if [ "$falhas" -ge 4 ]; then echo "Túnel caiu."; tail -n 40 tunel.log; exit 1; fi
    done
    echo "Sessão encerrada."
    ;;
  *) echo "uso: tunel.sh abrir | vigiar <minutos>"; exit 2 ;;
esac
