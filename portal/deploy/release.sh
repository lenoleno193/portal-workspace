#!/usr/bin/env bash
# 開発ポータルの版の入れ替え。
# 作業用の写しの portal/src を「版」としてコピーし、current を付け替えて再起動、
# /health が返事をしなければ前の版に戻す。
#
# 使い方: release.sh [--port 番号]
#         release.sh --app <プロジェクトの名前>   （projects/<名前>/src のアプリの版を入れ替える）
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
# --app のとき（ポータル本体・見張り役には触れない）:
#   版の置き場は ${PORTAL_APP_RELEASES:-~/app-releases}/<名前>/（版・current・history.log）
#   サービスは portal-app@<名前>、番号は projects/<名前>/project.json の app.port
#   データの置き場は ${PORTAL_APP_DATA:-~/app-data}/<名前>/（700 で作る。中身には触らない）
#   PORTAL_MAIN_PORT   ポータルの番号（既定 8800。版の app.env に書く）
#   PORTAL_NODE        project.json を読むための node（既定 node）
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

app=""
app_given=0
port_given=0
while [ $# -gt 0 ]; do
  case "$1" in
    --port)
      [ $# -ge 2 ] || { echo "--port には番号が要ります" >&2; exit 2; }
      port="$2"
      port_given=1
      shift 2
      ;;
    --app)
      [ $# -ge 2 ] || { echo "--app には名前が要ります" >&2; exit 2; }
      app="$2"
      app_given=1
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

if [ "$app_given" -eq 1 ]; then
  # 名前を厳しく確かめる（英数字・_・- だけ、先頭は - 以外、64 文字まで、portal は使えない）
  if ! [[ "$app" =~ ^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$ ]] || [ "$app" = portal ]; then
    echo "--app の名前が正しくありません: $app" >&2
    exit 2
  fi
  [ "$port_given" -eq 0 ] || { echo "--app と --port は一緒に使えません" >&2; exit 2; }
  read -r -a node_cmd <<<"${PORTAL_NODE-node}"
  app_port="$("${node_cmd[@]}" -e '
    try {
      const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))?.app?.port;
      if (Number.isInteger(p) && p >= 8810 && p <= 8899) process.stdout.write(String(p));
    } catch {}
  ' "$repo/projects/$app/project.json" 2>/dev/null || true)"
  app_root="${PORTAL_APP_RELEASES:-$HOME/app-releases}"
  app_data="${PORTAL_APP_DATA:-$HOME/app-data}/$app"
  main_port="${PORTAL_MAIN_PORT:-8800}"
  releases="$app_root/$app"
  service="portal-app@$app"
  port="$app_port"
fi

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

# アプリ用：サービスを止めて無効にする（前の版が無いときの後始末）
stop_service() {
  "${sudo_cmd[@]}" "${systemctl_cmd[@]}" stop "$service" || true
  "${sudo_cmd[@]}" "${systemctl_cmd[@]}" disable "$service" || true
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
if [ -n "$app" ]; then
  src="$repo/projects/$app/src"
  if [ -z "$port" ]; then
    log "失敗: project.json の app.port（8810〜8899）が読めません: $app"
    exit 1
  fi
fi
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
if [ -n "$app" ]; then
  # 版の設定。データはアプリごとの置き場（~/app-data/<名前>）。中身には触らない
  cat >"$dest/app.env" <<ENV
PORT=$port
APP_DATA_DIR=$app_data
PORTAL_URL=http://127.0.0.1:$main_port
PORTAL_PORT=$main_port
PORTAL_COOKIE=portal_sid_$main_port
ENV
  mkdir -p "$app_data"
  chmod 700 "$app_data"
fi
log "版をつくりました: $name"

# 見張り役の本体も新しいものに更新する（ポータルの外で動くため、版の外に置く）
if [ -z "$app" ] && [ -f "$repo/portal/deploy/watchdog.sh" ]; then
  cp "$repo/portal/deploy/watchdog.sh" "$releases/watchdog.sh"
  chmod +x "$releases/watchdog.sh"
fi

# 2. 付け替えて再起動
previous="$(current_name)"
set_current "$name"
log "current を付け替えました: ${previous:-（なし）} -> $name"
if [ -n "$app" ]; then
  "${sudo_cmd[@]}" "${systemctl_cmd[@]}" enable "$service" || true
  # 起動の命令が失敗しても止まらず、下の確かめで前の版に戻す
  restart_service || log "起動の命令が失敗しました: $service"
else
  restart_service
fi

# 3. 返事を確かめる
if wait_health; then
  log "成功: $name が返事をしました（番号 $port）"
  # 新しい版が動いたので、見張り役の数え直しもここから（ポータル本体のときだけ）
  [ -n "$app" ] || printf '0\n0\n' >"$releases/watchdog.state"
else
  log "失敗: $name が ${wait_sec} 秒以内に返事をしません"
  if [ -n "$previous" ] && [ -d "$releases/$previous" ]; then
    set_current "$previous"
    restart_service || [ -n "$app" ]
    if wait_health; then
      log "前の版 $previous に戻しました（返事あり）"
    else
      log "前の版 $previous に戻しましたが、返事がありません。手で確かめてください"
    fi
  else
    rm -f "$releases/current"
    if [ -n "$app" ]; then
      stop_service
      log "戻す先の版がありません。サービスを止めました。手で確かめてください"
    else
      log "戻す先の版がありません。手で確かめてください"
    fi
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
