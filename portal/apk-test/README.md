# apk-test（アプリの配布と更新の検証）

```
main に push ──> GitHub Actions がビルド・署名 ──> ブランチ apk-test-dist に apk と info.json
                                                        │ 1 分ごとに git fetch（ラズパイ）
                                                        ▼
スマホ <── リンクから入れる ── Apache /var/www/html/apk-test/ <── pi/fetch.sh（sha256 を確かめて置く）
```

## 番号の上げ方
`version.txt` の整数を 1 つ増やして main に push する（versionCode と versionName の両方になる）。
増えていないと、スマホは「更新」として入れられない。

## 必要な設定（持ち主が行う）
- GitHub の Secrets に `APK_TEST_KEYSTORE`（PKCS12 を base64 にした 1 行）と `APK_TEST_KEY_PASSWORD`。未登録だと署名なしビルドまでで終わり、配布しない。
- ラズパイで `pi/apk-test-fetch.{service,timer}` を systemd に入れ、`pi/index.html` を公開先に置く。

## 片づけ方
- ラズパイ: timer を止めて無効にし、unit を消す。`/var/www/html/apk-test` と `~/apk-test` を消す。
- GitHub: ブランチ `apk-test-dist`、Secrets 2 つ、`.github/workflows/apk-test.yml` を消す。
- スマホ: 「更新テスト」をアンインストール。
