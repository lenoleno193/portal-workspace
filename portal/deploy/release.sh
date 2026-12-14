#!/usr/bin/env bash
# 開発ポータルの版の入れ替え。
# 作業用の写しの portal/src を「版」としてコピーし、current を付け替えて再起動、
# /health が返事をしなければ前の版に戻す。
#
# 使い方: release.sh [--port 番号]
# 環境変数（試験用に差し替えられる）:
#   PORTAL_RELEASES    版の置き場（既定 ~/portal-releases）
#   PORTAL_SERVICE     サービス名（既定 portal-dev）
#   PORTAL_REPO        作業用の写し（既定 ~/portal-workspace）
#   PORTAL_PORT        確かめる番号（既定 8800。--port でも指定できる）
#   PORTAL_HEALTH_WAIT 返事を待つ秒数（既定 30）
#   PORTAL_KEEP        残す版の数（既定 3）
#   PORTAL_SYSTEMCTL / PORTAL_SUDO / PORTAL_CURL  使うコマンド（既定 systemctl / sudo / curl）
#   PORTAL_LINK_MODE   symlink（既定）か file（symlink が作れない PC の試験用）
#   PORTAL_STAMP       版の日時の部分を固定する（試験用）
set -euo pipefail

releases="${PORTAL_RELEASES:-$HOME/portal-releases}"
service="${PORTAL_SERVICE:-portal-dev}"
repo="${PORTAL_REPO:-$HOME/portal-workspace}"
port="${PORTAL_PORT:-8800}"
wait_sec="${PORTAL_HEALTH_WAIT:-30}"
keep="${PORTAL_KEEP:-3}"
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
    -h | --help)
      sed -n '2,3p' "$0"
      exit 0
      ;;
    *)
      echo "知らないオプション: $1" >&2
      exit 2
      ;;
  esac
done

history_log="$releases/history.log"
mkdir -p "$releases"

log() {
  local line
  line="$(date '+%Y-%m-%d %H:%M:%S') [release] $*"
  echo "$line"
  echo "$line" >>"$history_log"
}

# current が指している版の名前（無ければ空）
current_name() {
  if [ "$link_mode" = file ]; then
    [ -f "$releases/current" ] && basename "$(cat "$releases/current")" || true
  else
    [ -L "$releases/current" ] && basename "$(readlink "$releases/current")" || true
  fi
}

# current を指定の版に付け替える
set_current() {
  local name="$1"
  if [ "$link_mode" = file ]; then
    printf '%s\n' "$releases/$name" >"$releases/current.tmp"
    mv -f "$releases/current.tmp" "$releases/current"
  else
    ln -sfn "$releases/$name" "$releases/current.tmp"
    mv -T "$releases/current.tmp" "$releases/current"
  fi
}

restart_service() {
  "${sudo_cmd[@]}" "${systemctl_cmd[@]}" restart "$service"
}

# /health を wait_sec 秒まで確かめる。返事が ok なら 0
wait_health() {
  local waited=0 body
  while :; do
    body="$("${curl_cmd[@]}" -fsS -m 3 "http://127.0.0.1:$port/health" 2>/dev/null || true)"
    [ "$body" = ok ] && return 0
    [ "$waited" -ge "$wait_sec" ] && return 1
    sleep 1
    waited=$((waited + 1))
  done
}

src="$repo/portal/src"
[ -d "$src" ] || { log "失敗: コピー元がありません: $src"; exit 1; }

sha="$(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo nogit)"
stamp="${PORTAL_STAMP:-$(date +%Y%m%d-%H%M%S)}"
name="$stamp-$sha"
dest="$releases/$name"
if [ -e "$dest" ]; then
  log "失敗: 同じ名前の版がすでにあります: $name"
  exit 1
fi

# 1. 版をつくる（node_modules と test は除く）
mkdir -p "$dest"
shopt -s dotglob nullglob
for item in "$src"/*; do
  base="$(basename "$item")"
  case "$base" in
    node_modules | test) continue ;;
  esac
  cp -a "$item" "$dest/"
done
shopt -u dotglob nullglob
log "版をつくりました: $name"

# 見張り役の本体も新しいものに更新する（ポータルの外で動くため、版の外に置く）
if [ -f "$repo/portal/deploy/watchdog.sh" ]; then
  cp "$repo/portal/deploy/watchdog.sh" "$releases/watchdog.sh"
  chmod +x "$releases/watchdog.sh"
fi

# 2. 付け替えて再起動
previous="$(current_name)"
set_current "$name"
log "current を付け替えました: ${previous:-（なし）} -> $name"
restart_service

# 3. 返事を確かめる
if wait_health; then
  log "成功: $name が返事をしました（番号 $port）"
  # 新しい版が動いたので、見張り役の数え直しもここから
  printf '0\n0\n' >"$releases/watchdog.state"
else
  log "失敗: $name が ${wait_sec} 秒以内に返事をしません"
  if [ -n "$previous" ] && [ -d "$releases/$previous" ]; then
    set_current "$previous"
    restart_service
    if wait_health; then
      log "前の版 $previous に戻しました（返事あり）"
    else
      log "前の版 $previous に戻しましたが、返事がありません。手で確かめてください"
    fi
  else
    rm -f "$releases/current"
    log "戻す先の版がありません。手で確かめてください"
  fi
  rm -rf "${dest:?}"
  exit 1
fi

# 4. 古い版を消す（新しい順に keep 個だけ残す。current の指す版は消さない）
now_current="$(current_name)"
count=0
while IFS= read -r old; do
  count=$((count + 1))
  [ "$count" -le "$keep" ] && continue
  [ "$old" = "$now_current" ] && continue
  rm -rf "${releases:?}/$old"
  log "古い版を消しました: $old"
done < <(find "$releases" -mindepth 1 -maxdepth 1 -type d -name '[0-9]*' -printf '%f\n' | sort -r)
