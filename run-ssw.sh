#!/bin/bash

# timezone
export TZ=America/Sao_Paulo

# diretório base
BASE_DIR="/home/rodrigo/projetodago/opt/ssw-bot"
cd "$BASE_DIR" || exit 1

# carrega variáveis do .env (cron não carrega sozinho)
if [ -f .env ]; then
  export $(grep -v '^#' .env | xargs)
fi

# logs do cron
LOG_DIR="$BASE_DIR/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/cron_$(date +%F).log"

# lock file (impede rodar 2x ao mesmo tempo)
LOCK_FILE="/tmp/ssw-bot.lock"

# O SSW recusa navegador headless (403 Forbidden): sem tela (servidor, sem DISPLAY) o node roda
# dentro de um Xvfb — igual ao run-pendentes.sh / run-baixa.sh. (02/12/2026)
NODE_BIN="/usr/bin/node"  # mesmo node de antes (cron)
if [ -z "$DISPLAY" ] && command -v xvfb-run >/dev/null 2>&1; then
  RODAR=(xvfb-run -a -s "-screen 0 1366x768x24" "$NODE_BIN")
else
  RODAR=("$NODE_BIN")
fi

{
  echo "[$(date)] 🔐 Tentando adquirir lock..."

  # fd 200 controla o lock
  flock -n 200
  if [ $? -ne 0 ]; then
    echo "[$(date)] ⛔ Já existe uma execução em andamento. Abortando."
    exit 0
  fi

  echo "[$(date)] ✅ Lock adquirido. Iniciando robô..."

  # 200>&- : Xvfb/node não herdam a trava (um Xvfb órfão a segurou de 03 a 07/12/2026)
  "${RODAR[@]}" rodar_todos.js 200>&-

  echo "[$(date)] ✅ Robô finalizado."

} 200>"$LOCK_FILE" >> "$LOG" 2>&1
