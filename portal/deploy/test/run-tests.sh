#!/usr/bin/env bash
# release.sh と watchdog.sh の試験。本物の systemctl / sudo / curl は使わず、偽物に差し替える。
# Git Bash（Windows）でも動く。symlink が作れない環境では current を文字を書いた
# ふつうのファイルにして試す（PORTAL_LINK_MODE=file）。その場合、本物の symlink の
# 付け替え（ln -sfn と mv -T）はこの試験では確かめられない。
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
deploy="$(dirname "$here")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# symlink が本当に作れるか調べる
mkdir "$work/probe"
ln -s probe "$work/probe-link" 2>/dev/null || true
if [ -L "$work/probe-link" ] && [ "$(readlink "$work/probe-link")" = probe ]; then
  export PORTAL_LINK_MODE=symlink
else
  export PORTAL_LINK_MODE=file
fi
echo "current の方式: $PORTAL_LINK_MODE"

# ---- 偽物のコマンド ----
fake="$work/fake"
mkdir -p "$fake"
export FAKE_DIR="$fake"
cat >"$fake/systemctl" <<'F'
#!/usr/bin/env bash
case "$1" in
  restart | enable | stop | disable)
    echo "$1 $2" >>"$FAKE_DIR/calls"
    # FAKE_RESTART=fail なら、起動の命令そのものが失敗する
    [ "$1" = restart ] && [ "${FAKE_RESTART:-}" = fail ] && exit 1
    exit 0
    ;;
  is-enabled) cat "$FAKE_DIR/enabled" 2>/dev/null || echo enabled ;;
  is-active) cat "$FAKE_DIR/active" 2>/dev/null || echo active ;;
esac
F
cat >"$fake/sudo" <<'F'
#!/usr/bin/env bash
exec "$@"
F
# 偽の curl: current の版の server.js に OK と書いてあれば ok を返す。
# FAKE_HEALTH=down なら常に返事なし。
cat >"$fake/curl" <<'F'
#!/usr/bin/env bash
[ "${FAKE_HEALTH:-}" = down ] && exit 7
base="${FAKE_CURRENT_DIR:-$PORTAL_RELEASES}"
if [ "$PORTAL_LINK_MODE" = file ]; then cur="$(cat "$base/current")"; else cur="$base/current"; fi
grep -q OK "$cur/server.js" 2>/dev/null || exit 22
echo ok
F
chmod +x "$fake"/*
export PORTAL_SYSTEMCTL="$fake/systemctl" PORTAL_SUDO="$fake/sudo" PORTAL_CURL="$fake/curl"
export PORTAL_RELEASES="$work/releases" PORTAL_REPO="$work/repo" PORTAL_SERVICE=portal-test
export PORTAL_HEALTH_WAIT=1 PORTAL_PORT=18800

# ---- 偽の作業用の写し ----
mkdir -p "$PORTAL_REPO/portal/src/node_modules/x" "$PORTAL_REPO/portal/src/test" "$PORTAL_REPO/portal/deploy"
echo dep >"$PORTAL_REPO/portal/src/node_modules/x/i.js"
echo t >"$PORTAL_REPO/portal/src/test/t.js"
cp "$deploy/watchdog.sh" "$PORTAL_REPO/portal/deploy/watchdog.sh"
git -C "$PORTAL_REPO" init -q 2>/dev/null
git -C "$PORTAL_REPO" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init 2>/dev/null

pass=0
failn=0
check() { # 説明 条件（0 なら成功）
  if [ "$2" -eq 0 ]; then
    echo "  ok   $1"
    pass=$((pass + 1))
  else
    echo "  NG   $1"
    failn=$((failn + 1))
  fi
}
cur_name() {
  if [ "$PORTAL_LINK_MODE" = file ]; then basename "$(cat "$PORTAL_RELEASES/current")"; else basename "$(readlink "$PORTAL_RELEASES/current")"; fi
}
count_versions() { find "$PORTAL_RELEASES" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' '; }
set_src() { echo "// $1" >"$PORTAL_REPO/portal/src/server.js"; }
release() { # 日時の部分
  PORTAL_STAMP="$1" bash "$deploy/release.sh" >"$work/out.txt" 2>&1
}
run_wd() { bash "$deploy/watchdog.sh"; }
state_line() { sed -n "$1p" "$PORTAL_RELEASES/watchdog.state"; }

echo "[1] 版が作られ current が付け替わる"
set_src OK1
release 20260101-000001
check "終了コード 0" $?
check "current が新しい版を指す" "$([[ "$(cur_name)" == 20260101-000001-* ]] && echo 0 || echo 1)"
check "server.js がコピーされた" "$([ -f "$PORTAL_RELEASES/$(cur_name)/server.js" ] && echo 0 || echo 1)"
check "node_modules と test はコピーされない" "$([ ! -e "$PORTAL_RELEASES/$(cur_name)/node_modules" ] && [ ! -e "$PORTAL_RELEASES/$(cur_name)/test" ] && echo 0 || echo 1)"
check "再起動が呼ばれた" "$(grep -q 'restart portal-test' "$fake/calls" && echo 0 || echo 1)"
check "history.log に残った" "$(grep -q '成功' "$PORTAL_RELEASES/history.log" && echo 0 || echo 1)"
check "見張り役の本体が置かれた" "$([ -x "$PORTAL_RELEASES/watchdog.sh" ] && echo 0 || echo 1)"

echo "[2] 3 つだけ残る"
for i in 2 3 4 5; do
  set_src "OK$i"
  release "20260101-00000$i"
done
check "版は 3 つ" "$([ "$(count_versions)" = 3 ]; echo $?)"
check "最新が current" "$([[ "$(cur_name)" == 20260101-000005-* ]] && echo 0 || echo 1)"
check "古い版（1, 2）が消えた" "$([ -z "$(find "$PORTAL_RELEASES" -maxdepth 1 -name '2026010100000[12]-*')" ] && echo 0 || echo 1)"
check "消したことが記録された" "$(grep -q '古い版を消しました' "$PORTAL_RELEASES/history.log" && echo 0 || echo 1)"

echo "[3] health がだめなら前の版に戻る"
before="$(cur_name)"
set_src NG-SERVER
release 20260101-000006
rc=$?
check "終了コード 1" "$([ "$rc" = 1 ]; echo $?)"
check "current が元の版のまま" "$([ "$(cur_name)" = "$before" ]; echo $?)"
check "失敗した版は残らない" "$([ ! -e "$PORTAL_RELEASES"/20260101-000006-* ]; echo $?)"
check "戻したことが記録された" "$(grep -q '前の版 .* に戻しました' "$PORTAL_RELEASES/history.log" && echo 0 || echo 1)"
check "版は 3 つのまま" "$([ "$(count_versions)" = 3 ]; echo $?)"

echo "[4] 見張り役: 3 回目で戻す"
good_old="$(cur_name)"
set_src OK7
release 20260101-000007
newest="$(cur_name)"
: >"$fake/calls"
export FAKE_HEALTH=down
run_wd
run_wd
check "2 回目まではそのまま" "$([ "$(cur_name)" = "$newest" ]; echo $?)"
check "回数が 2" "$([ "$(state_line 1)" = 2 ]; echo $?)"
run_wd
check "3 回目で 1 つ前に戻った" "$([ "$(cur_name)" = "$good_old" ] || [ "$(cur_name)" != "$newest" ]; echo $?)"
check "再起動が呼ばれた" "$(grep -q restart "$fake/calls" && echo 0 || echo 1)"
check "history.log に残った" "$(grep -q '\[watchdog\].*前の版に戻しました' "$PORTAL_RELEASES/history.log" && echo 0 || echo 1)"
after_first="$(cur_name)"

echo "[5] 戻したあともだめなら、さらには戻さない"
: >"$fake/calls"
for _ in 1 2 3 4 5 6 7 8; do run_wd; done
check "current は動かない" "$([ "$(cur_name)" = "$after_first" ]; echo $?)"
check "再起動も呼ばれない" "$([ ! -s "$fake/calls" ]; echo $?)"
check "「これ以上は戻しません」が 1 回だけ記録" "$([ "$(grep -c 'これ以上は戻しません' "$PORTAL_RELEASES/history.log")" = 1 ]; echo $?)"

echo "[6] 成功で回数が 0 に戻る"
unset FAKE_HEALTH
set_src OK8
release 20260101-000008
export FAKE_HEALTH=down
run_wd
run_wd
check "回数が 2" "$([ "$(state_line 1)" = 2 ]; echo $?)"
unset FAKE_HEALTH
run_wd
check "回数が 0" "$([ "$(state_line 1)" = 0 ]; echo $?)"
check "戻し済みの印も消えた" "$([ "$(state_line 2)" = 0 ]; echo $?)"

echo "[7] 止められているときは何もしない"
export FAKE_HEALTH=down
cur_before="$(cur_name)"
: >"$fake/calls"
echo disabled >"$fake/enabled"
for _ in 1 2 3 4; do run_wd; done
check "disabled: current は動かない" "$([ "$(cur_name)" = "$cur_before" ]; echo $?)"
check "disabled: 再起動なし・回数 0" "$([ ! -s "$fake/calls" ] && [ "$(state_line 1)" = 0 ]; echo $?)"
rm -f "$fake/enabled"
echo inactive >"$fake/active"
for _ in 1 2 3 4; do run_wd; done
check "inactive: current は動かない" "$([ "$(cur_name)" = "$cur_before" ]; echo $?)"
check "inactive: 再起動なし・回数 0" "$([ ! -s "$fake/calls" ] && [ "$(state_line 1)" = 0 ]; echo $?)"
rm -f "$fake/active"
unset FAKE_HEALTH

echo "[8] --app: 初回の成功"
export PORTAL_APP_RELEASES="$work/app-releases" PORTAL_APP_DATA="$work/app-data" PORTAL_MAIN_PORT=18800
app_dir="$PORTAL_APP_RELEASES/app1"
export FAKE_CURRENT_DIR="$app_dir"
mkdir -p "$PORTAL_REPO/projects/app1/src/node_modules/x" "$PORTAL_REPO/projects/app1/src/test"
echo '{"title":"ア","app":{"kind":"web","port":8815}}' >"$PORTAL_REPO/projects/app1/project.json"
echo dep >"$PORTAL_REPO/projects/app1/src/node_modules/x/i.js"
echo t >"$PORTAL_REPO/projects/app1/src/test/t.js"
app_src() { echo "// $1" >"$PORTAL_REPO/projects/app1/src/server.js"; }
app_cur() { if [ "$PORTAL_LINK_MODE" = file ]; then basename "$(cat "$app_dir/current")"; else basename "$(readlink "$app_dir/current")"; fi; }
app_release() { PORTAL_STAMP="$1" bash "$deploy/release.sh" --app app1 >"$work/out.txt" 2>&1; }
portal_before="$(cur_name)"
portal_wd_before="$(cat "$PORTAL_RELEASES/watchdog.state")"
mkdir -p "$PORTAL_APP_DATA/app1"
echo keep >"$PORTAL_APP_DATA/app1/data.txt"
: >"$fake/calls"
app_src OK1
app_release 20260201-000001
check "終了コード 0" $?
check "current が新しい版を指す" "$([[ "$(app_cur)" == 20260201-000001-* ]] && echo 0 || echo 1)"
check "server.js がコピーされ、node_modules と test は除く" "$([ -f "$app_dir/$(app_cur)/server.js" ] && [ ! -e "$app_dir/$(app_cur)/node_modules" ] && [ ! -e "$app_dir/$(app_cur)/test" ] && echo 0 || echo 1)"
check "app.env の中身" "$(grep -qx 'PORT=8815' "$app_dir/$(app_cur)/app.env" && grep -qx "APP_DATA_DIR=$PORTAL_APP_DATA/app1" "$app_dir/$(app_cur)/app.env" && grep -qx 'PORTAL_URL=http://127.0.0.1:18800' "$app_dir/$(app_cur)/app.env" && grep -qx 'PORTAL_PORT=18800' "$app_dir/$(app_cur)/app.env" && grep -qx 'PORTAL_COOKIE=portal_sid_18800' "$app_dir/$(app_cur)/app.env" && echo 0 || echo 1)"
check "enable と restart が portal-app@app1 に" "$(grep -qx 'enable portal-app@app1' "$fake/calls" && grep -qx 'restart portal-app@app1' "$fake/calls" && echo 0 || echo 1)"
check "history.log は app-releases/app1 に残る" "$(grep -q '成功' "$app_dir/history.log" && echo 0 || echo 1)"
check "データの置き場は残り、中身に触れない" "$([ "$(cat "$PORTAL_APP_DATA/app1/data.txt")" = keep ] && echo 0 || echo 1)"
if [ "$PORTAL_LINK_MODE" != file ]; then
  check "データの置き場は 700" "$([ "$(stat -c %a "$PORTAL_APP_DATA/app1")" = 700 ] && echo 0 || echo 1)"
fi
check "ポータル本体の current・history.log・見張り役の状態は変わらない" "$([ "$(cur_name)" = "$portal_before" ] && [ "$(cat "$PORTAL_RELEASES/watchdog.state")" = "$portal_wd_before" ] && ! grep -q 'app1' "$PORTAL_RELEASES/history.log" && echo 0 || echo 1)"
check "ポータルの再起動は呼ばれない" "$(! grep -q 'portal-test' "$fake/calls" && echo 0 || echo 1)"
check "見張り役の本体は app の置き場に置かない" "$([ ! -e "$app_dir/watchdog.sh" ] && echo 0 || echo 1)"

echo "[9] --app: 更新（3 つだけ残る）"
for i in 2 3 4 5; do
  app_src "OK$i"
  app_release "20260201-00000$i"
done
check "最新が current" "$([[ "$(app_cur)" == 20260201-000005-* ]] && echo 0 || echo 1)"
check "版は 3 つ" "$([ "$(find "$app_dir" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')" = 3 ]; echo $?)"

echo "[10] --app: 失敗したら前の版に戻る"
app_before="$(app_cur)"
: >"$fake/calls"
app_src NG-SERVER
app_release 20260201-000006
rc=$?
check "終了コード 1" "$([ "$rc" = 1 ]; echo $?)"
check "current が元の版のまま" "$([ "$(app_cur)" = "$app_before" ]; echo $?)"
check "失敗した版は残らない" "$([ ! -e "$app_dir"/20260201-000006-* ]; echo $?)"
check "戻したことが記録された" "$(grep -q '前の版 .* に戻しました' "$app_dir/history.log" && echo 0 || echo 1)"
check "止めたり無効にしたりはしない" "$(! grep -q '^stop\|^disable' "$fake/calls" && echo 0 || echo 1)"

echo "[10b] --app: 起動の命令そのものが失敗しても、前の版に戻す"
app_src NG-SERVER
export FAKE_RESTART=fail
app_release 20260201-000007
check "終了コード 1" "$([ $? -eq 1 ]; echo $?)"
unset FAKE_RESTART
check "current が元の版のまま" "$([ "$(app_cur)" = "$app_before" ]; echo $?)"
check "失敗が記録された（画面が結果を読める）" "$(grep -q '失敗: 20260201-000007' "$app_dir/history.log" && echo 0 || echo 1)"

echo "[11] --app: 初回の失敗（前の版が無い）"
mkdir -p "$PORTAL_REPO/projects/app2/src"
echo '{"app":{"kind":"web","port":8816}}' >"$PORTAL_REPO/projects/app2/project.json"
echo "// NG" >"$PORTAL_REPO/projects/app2/src/server.js"
: >"$fake/calls"
export FAKE_CURRENT_DIR="$PORTAL_APP_RELEASES/app2"
PORTAL_STAMP=20260201-000010 bash "$deploy/release.sh" --app app2 >"$work/out.txt" 2>&1
rc=$?
check "終了コード 1" "$([ "$rc" = 1 ]; echo $?)"
check "current が無い" "$([ ! -e "$PORTAL_APP_RELEASES/app2/current" ]; echo $?)"
check "版が残らない" "$([ ! -e "$PORTAL_APP_RELEASES"/app2/20260201-* ]; echo $?)"
check "サービスを止めて無効にした" "$(grep -qx 'stop portal-app@app2' "$fake/calls" && grep -qx 'disable portal-app@app2' "$fake/calls" && echo 0 || echo 1)"
check "記録に残った" "$(grep -q '戻す先の版がありません' "$PORTAL_APP_RELEASES/app2/history.log" && echo 0 || echo 1)"
check "データの置き場は作られている（中身は触らない）" "$([ -d "$PORTAL_APP_DATA/app2" ] && echo 0 || echo 1)"

echo "[12] --app: 変な名前・組み合わせは断る"
export FAKE_CURRENT_DIR="$app_dir"
before_count="$(find "$PORTAL_APP_RELEASES" -mindepth 1 | wc -l | tr -d ' ')"
: >"$fake/calls"
bad_ok=0
for bad in '../x' 'a b' '' '-x' 'portal' 'a/b' 'x;y' '.' '..' "$(printf 'a%.0s' $(seq 1 70))"; do
  bash "$deploy/release.sh" --app "$bad" >"$work/out.txt" 2>&1
  [ $? -eq 2 ] || { bad_ok=1; echo "    通ってしまった: '$bad'"; }
done
check "変な名前は終了コード 2" "$bad_ok"
bash "$deploy/release.sh" --app >"$work/out.txt" 2>&1
check "名前なしは終了コード 2" "$([ $? -eq 2 ]; echo $?)"
bash "$deploy/release.sh" --app app1 --port 9000 >"$work/out.txt" 2>&1
check "--port との組み合わせは終了コード 2" "$([ $? -eq 2 ]; echo $?)"
mkdir -p "$PORTAL_REPO/projects/noport/src"
echo '{"title":"x"}' >"$PORTAL_REPO/projects/noport/project.json"
echo OK >"$PORTAL_REPO/projects/noport/src/server.js"
bash "$deploy/release.sh" --app noport >"$work/out.txt" 2>&1
check "app.port が無ければ失敗（終了コード 1）" "$([ $? -eq 1 ]; echo $?)"
check "何も呼ばれず、何も作られない" "$([ ! -s "$fake/calls" ] && [ "$(find "$PORTAL_APP_RELEASES" -mindepth 1 | wc -l | tr -d ' ')" -le $((before_count + 2)) ] && [ ! -e "$PORTAL_APP_RELEASES/noport/current" ] && echo 0 || echo 1)"
unset FAKE_CURRENT_DIR

echo
echo "結果: 成功 $pass / 失敗 $failn（current の方式: $PORTAL_LINK_MODE）"
[ "$failn" -eq 0 ]
