# アプリのひな形（Web）

開発ポータルの「直す担当」が、`projects/<id>/src` にまだ何も無いときに写す土台です。
開くと「<表示名>：動いています」と出る 1 ページだけが入っています。

## 決まりごと

- 外の部品は使わない。Node の標準機能だけで作る（`eslint` と `prettier` は開発用だけ）。
- データは環境変数 `APP_DATA_DIR` の下だけに置く。置き場は起動時に 700 で作る（`ensureDataDir`）。
- `/health` 以外は、すべてポータルのログインが必要。`portal-login.js` と `app.js` のログイン確認は消さない。
- 書き込み（POST など）は、Origin が自分の Host と一致するときだけ通す。
- 本物の個人情報を、テストやコードに書かない。

## 環境変数

| 名前          | 既定                  | 意味                                         |
| ------------- | --------------------- | -------------------------------------------- |
| PORT          | 3000                  | 待ち受けの番号（本番は project.json の番号） |
| APP_DATA_DIR  | （必須）              | データの置き場                               |
| PORTAL_URL    | http://127.0.0.1:8800 | ポータルの住所（ログインの確認に使う）       |
| PORTAL_PORT   | 8800                  | ログイン画面へ戻すときの、ポータルの番号     |
| PORTAL_COOKIE | `portal_sid_<番号>`   | ポータルのログインの印の名前                 |

ログイン確認は、届いた cookie のうちポータルの印だけを `PORTAL_URL/api/session` に送ります（3 秒で打ち切り。失敗は未ログイン扱い。成功は最長 30 秒だけ覚える）。

## 作り物のデータ（seed.js）

- 作り物は、環境変数 `APP_SEED_SAMPLE=1` のときだけ入る（既定は入れない。本番は渡さない）。置き場にデータがあれば何もしない。
- ポータルの試作が確かな印（例：`APP_SEED_SAMPLE=1`）を渡すようになるまで、試作でもデータは空で始まる。

## 画面

ホーム・予約・採血・医療費・画像アップロード・テンプレート（メニュー）と、手入力（予約・医療費の画面から）。
読み取りは `reader.js`（ラズパイの Claude Code を非対話モードで呼ぶ）。保存前の画像は `APP_DATA_DIR/pending`、保存した写真は `APP_DATA_DIR/photos`。

## バックアップ

```
APP_DATA_DIR=<置き場> npm run backup -- <写し先のフォルダ>      # health-backup-日時/ に health.db と photos/ を写す
APP_DATA_DIR=<空の置き場> npm run restore -- <health-backup-日時のフォルダ>
```

## 動かす・試す

```
npm ci
APP_DATA_DIR=./.data npm start
npm test
npm run lint
```
