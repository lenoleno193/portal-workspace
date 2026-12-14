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
  restart) echo "restart $2" >>"$FAKE_DIR/calls" ;;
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
if [ "$PORTAL_LINK_MODE" = file ]; then cur="$(cat "$PORTAL_RELEASES/current")"; else cur="$PORTAL_RELEASES/current"; fi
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

echo
echo "結果: 成功 $pass / 失敗 $failn（current の方式: $PORTAL_LINK_MODE）"
[ "$failn" -eq 0 ]
