#!/usr/bin/env bash
# 配布ブランチ（既定 apk-test-dist）に apk と info.json を普通のコミットで足す。
# 必要な環境変数: APK VERSION_CODE COMMIT REMOTE_URL（任意: AUTH_HEADER DIST_BRANCH）
set -eu

BRANCH="${DIST_BRANCH:-apk-test-dist}"
case "$VERSION_CODE" in '' | *[!0-9]*) echo "VERSION_CODE が整数でない" >&2; exit 1 ;; esac

SRC_APK=$(realpath "$APK")
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

g() {
  if [ -n "${AUTH_HEADER:-}" ]; then
    git -c "http.extraheader=$AUTH_HEADER" "$@"
  else
    git "$@"
  fi
}

cd "$WORK"
git init -q
git remote add origin "$REMOTE_URL"
if g ls-remote --exit-code --heads origin "$BRANCH" > /dev/null; then
  g fetch -q --depth 1 origin "$BRANCH"
  git checkout -q -B "$BRANCH" FETCH_HEAD
else
  git checkout -q --orphan "$BRANCH"
fi

cp "$SRC_APK" apk-test.apk
SHA=$(sha256sum apk-test.apk | cut -d' ' -f1)
SIZE=$(wc -c < apk-test.apk | tr -d ' ')
BUILT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
printf '{"versionCode":%s,"sha256":"%s","size":%s,"commit":"%s","builtAt":"%s"}\n' \
  "$VERSION_CODE" "$SHA" "$SIZE" "$COMMIT" "$BUILT" > info.json

git add apk-test.apk info.json
git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit -q -m "apk-test 版 $VERSION_CODE を配布 (${COMMIT})"
g push origin "HEAD:refs/heads/$BRANCH"
