#!/usr/bin/env bash
# 開発ポータルの見張り役。systemd のタイマーから 1 分ごとに呼ばれる。
# /health が続けて 3 回返事をしなければ、current を 1 つ前の版に戻して再起動する。
# 戻したあとも動かないときは、さらに前には戻さず記録だけ残す。
#
# 環境変数は release.sh と同じ（PORTAL_RELEASES / PORTAL_SERVICE / PORTAL_PORT /
# PORTAL_SYSTEMCTL / PORTAL_SUDO / PORTAL_CURL / PORTAL_LINK_MODE）。
#   PORTAL_FAIL_LIMIT  戻すまでの失敗回数（既定 3）
set -euo pipefail

releases="${PORTAL_RELEASES:-$HOME/portal-releases}"
service="${PORTAL_SERVICE:-portal-dev}"
port="${PORTAL_PORT:-8800}"
limit="${PORTAL_FAIL_LIMIT:-3}"
link_mode="${PORTAL_LINK_MODE:-symlink}"
read -r -a systemctl_cmd <<<"${PORTAL_SYSTEMCTL-systemctl}"
read -r -a sudo_cmd <<<"${PORTAL_SUDO-sudo}"
read -r -a curl_cmd <<<"${PORTAL_CURL-curl}"

while [ $# -gt 0 ]; do
  case "$1" in
    --port)
      [ $# -ge 2 ] || { echo "--port には番号が要ります" >&2; exit 2; }
      port="$2"
      shift 2
      ;;
    *)
      echo "知らないオプション: $1" >&2
      exit 2
      ;;
  esac
done

history_log="$releases/history.log"
state_file="$releases/watchdog.state"
mkdir -p "$releases"

log() {
  echo "$(date '+%Y-%m-%d %H:%M:%S') [watchdog] $*" >>"$history_log"
}

# 状態ファイル: 1 行目 失敗の回数、2 行目 戻したあとか（1 なら戻し済み）
fails=0
rolled=0
if [ -f "$state_file" ]; then
  fails="$(sed -n 1p "$state_file")"
  rolled="$(sed -n 2p "$state_file")"
  case "$fails" in '' | *[!0-9]*) fails=0 ;; esac
  case "$rolled" in 1) ;; *) rolled=0 ;; esac
fi
save_state() {
  printf '%s\n%s\n' "$1" "$2" >"$state_file"
}

# 意図して止められているときは何もしない（回数も 0 に戻す）
enabled_state="$("${systemctl_cmd[@]}" is-enabled "$service" 2>/dev/null || true)"
active_state="$("${systemctl_cmd[@]}" is-active "$service" 2>/dev/null || true)"
case "$enabled_state" in
  disabled | masked | masked-runtime)
    save_state 0 0
    exit 0
    ;;
esac
if [ "$active_state" = inactive ]; then
  save_state 0 0
  exit 0
fi

body="$("${curl_cmd[@]}" -fsS -m 10 "http://127.0.0.1:$port/health" 2>/dev/null || true)"
if [ "$body" = ok ]; then
  if [ "$fails" -gt 0 ] || [ "$rolled" = 1 ]; then
    log "返事が戻りました（失敗 ${fails} 回のあと）"
  fi
  save_state 0 0
  exit 0
fi

# 戻したあとも動かない: 記録だけ残して、これ以上は戻さない
if [ "$rolled" = 1 ]; then
  if [ "$fails" -lt "$limit" ]; then
    fails=$((fails + 1))
    if [ "$fails" -ge "$limit" ]; then
      log "戻したあとも返事がありません（$fails 回）。これ以上は戻しません。手で確かめてください"
    fi
    save_state "$fails" 1
  fi
  exit 0
fi

fails=$((fails + 1))
if [ "$fails" -lt "$limit" ]; then
  log "返事がありません（$fails/$limit 回目）"
  save_state "$fails" 0
  exit 0
fi

# 1 つ前の版を探す（名前は日時で始まるので、並べ替えれば古い順になる）
if [ "$link_mode" = file ]; then
  cur="$(basename "$(cat "$releases/current" 2>/dev/null || true)")"
else
  cur="$(basename "$(readlink "$releases/current" 2>/dev/null || true)")"
fi
prev=""
while IFS= read -r v; do
  [ "$v" = "$cur" ] && break
  prev="$v"
done < <(find "$releases" -mindepth 1 -maxdepth 1 -type d -name '[0-9]*' -printf '%f\n' | sort)

if [ -z "$prev" ]; then
  log "返事がありません（$fails 回）が、戻す先の版がありません。手で確かめてください"
  save_state "$fails" 1
  exit 0
fi

if [ "$link_mode" = file ]; then
  printf '%s\n' "$releases/$prev" >"$releases/current.tmp"
  mv -f "$releases/current.tmp" "$releases/current"
else
  ln -sfn "$releases/$prev" "$releases/current.tmp"
  mv -T "$releases/current.tmp" "$releases/current"
fi
"${sudo_cmd[@]}" "${systemctl_cmd[@]}" restart "$service"
log "返事がないため前の版に戻しました: ${cur:-（不明）} -> $prev"
save_state 0 1
