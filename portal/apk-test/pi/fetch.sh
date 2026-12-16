#!/usr/bin/env bash
# 配布ブランチ（apk-test-dist）だけを取り、検証できたら公開先へ置く。
# 差し替え用の環境変数: APK_TEST_REMOTE（接続先）APK_TEST_WEB（公開先）APK_TEST_HOME（作業場所）
set -eu

REMOTE="${APK_TEST_REMOTE:-git@github-portal-workspace:lenoleno193/portal-workspace.git}"
WEB="${APK_TEST_WEB:-/var/www/html/apk-test}"
REPO="${APK_TEST_HOME:-$HOME/apk-test}/repo"
BRANCH=apk-test-dist

# 配布ブランチがまだなければ静かに終わる
git ls-remote --exit-code --heads "$REMOTE" "$BRANCH" > /dev/null 2>&1 || exit 0

if [ ! -d "$REPO/.git" ]; then
  mkdir -p "$(dirname "$REPO")"
  git clone -q --single-branch --branch "$BRANCH" "$REMOTE" "$REPO"
else
  git -C "$REPO" fetch -q origin "$BRANCH"
  git -C "$REPO" merge -q --ff-only FETCH_HEAD
fi

# JSON の読み取り（node、なければ python3）
json_get() {
  if command -v node > /dev/null 2>&1; then
    node -e 'const o=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(o[process.argv[2]])' "$1" "$2"
  else
    python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$1" "$2"
  fi
}

INFO="$REPO/info.json"
APK="$REPO/apk-test.apk"
[ -f "$INFO" ] && [ -f "$APK" ] || { echo "info.json か apk がない" >&2; exit 1; }

VC=$(json_get "$INFO" versionCode)
WANT=$(json_get "$INFO" sha256)
case "$VC" in '' | *[!0-9]*) echo "versionCode が整数でない: $VC" >&2; exit 1 ;; esac
GOT=$(sha256sum "$APK" | cut -d' ' -f1)
if [ "$GOT" != "$WANT" ]; then
  echo "sha256 が一致しない。置かない" >&2
  exit 1
fi

# 変化がなければ何もしない
if [ -f "$WEB/info.json" ] && cmp -s "$INFO" "$WEB/info.json" && [ -f "$WEB/apk-test-$VC.apk" ]; then
  exit 0
fi

mkdir -p "$WEB"
cp "$APK" "$WEB/.apk-test-$VC.apk.tmp"
mv -f "$WEB/.apk-test-$VC.apk.tmp" "$WEB/apk-test-$VC.apk"
cp "$INFO" "$WEB/.info.json.tmp"
mv -f "$WEB/.info.json.tmp" "$WEB/info.json"
chmod 644 "$WEB/apk-test-$VC.apk" "$WEB/info.json"
echo "版 $VC を公開した"
