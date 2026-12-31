#!/usr/bin/env bash
# Linux の診断用起動。普段のランチャー・ターミナルの設定は変更しない。
set -euo pipefail

if [[ ${1:-} == --help || ${1:-} == -h ]]; then
  printf 'usage: %s [PROGRAM [ARG...]]\n' "$0"
  printf 'PROGRAM is disnans-app (the deb) when omitted.\n'
  printf 'Quit Disnans from the tray (終了) first.\n'
  printf 'Logs: ~/.3pino-works/disnans/app/logs (disnans/logs before the move)\n'
  printf 'Settings: DISNANS_LOG_DIR, GST_DEBUG, G_MESSAGES_DEBUG, RUST_BACKTRACE\n'
  exit 0
fi

if [[ $(uname -s) != Linux ]]; then
  echo 'this script is for Linux' >&2
  exit 1
fi
if command -v pgrep >/dev/null && pgrep -u "$(id -u)" -x disnans-app >/dev/null; then
  echo 'Disnans is running; quit it from the tray (終了), then run this again' >&2
  exit 2
fi
if [[ $# == 0 ]]; then set -- disnans-app; fi
if ! command -v "$1" >/dev/null; then
  echo "cannot run: $1" >&2
  exit 1
fi

umask 077
# Disnans は起動のときに logs/ を app/ に移す。移っていなければ一番上を使う（app-paths の managed と同じ選び方）
data_dir="${THREEPINO_WORKS_HOME:-$HOME/.3pino-works}/disnans"
if [[ -e $data_dir/app/logs || ( -d $data_dir/app && ! -e $data_dir/logs ) ]]; then
  logs_dir="$data_dir/app/logs"
else
  logs_dir="$data_dir/logs"
fi
log_dir="${DISNANS_LOG_DIR:-$logs_dir}"
mkdir -p "$log_dir"
log="$(mktemp "$log_dir/linux-$(date +%Y%m%d-%H%M%S)-XXXXXX.log")"
{
  printf '# disnans Linux diagnostic log\n# started: %s\n' "$(date -Is)"
  printf '# kernel: %s\n# session: %s\n' "$(uname -sr)" "${XDG_SESSION_TYPE:-unknown}"
  printf '# Native GTK/GStreamer/Rust logs; not a saved JavaScript console.\n'
} >> "$log"
nohup env \
  RUST_BACKTRACE="${RUST_BACKTRACE:-1}" \
  GST_DEBUG="${GST_DEBUG:-3}" GST_DEBUG_NO_COLOR=1 \
  G_MESSAGES_DEBUG="${G_MESSAGES_DEBUG:-all}" \
  "$@" >> "$log" 2>&1 </dev/null &
pid=$!
printf 'started for diagnosis (PID: %s), log: %s\n' "$pid" "$log"
if [[ $log == "$data_dir/logs/"* ]]; then
  printf 'if the start moved the logs: %s\n' "$data_dir/app/logs/${log##*/}"
fi
printf 'now reproduce the problem; the log may hold the machine name and paths\n'
