# 開発ポータル（第 1 段）

ログイン・プロジェクト一覧・資料を見る、までの最小の版です。設計は `portal/docs/design.html`。

## 動かし方

```
cd portal/src
npm install        # 開発用の eslint と prettier だけが入ります
npm run set-password
npm start          # 既定はポート 8800
```

## パスワードの決め方

ラズパイの端末で `npm run set-password` を実行し、ユーザー名とパスワード（2 回）を入れます。
`PORTAL_DATA_DIR/auth.json`（権限 600）に、元に戻せない形で保存されます。Git には入れません。
パスワードは引数や環境変数では渡せません。

## 環境変数

| 名前            | 既定                   | 意味                                |
| --------------- | ---------------------- | ----------------------------------- |
| PORT            | 8800                   | 待ち受けの番号                      |
| REPO_DIR        | このリポジトリの最上位 | `projects/` と `portal/` を探す場所 |
| PORTAL_DATA_DIR | ~/.portal-data         | auth.json を置く場所                |

`GET /health` はログイン不要で `ok` を返します（見張り役用）。

## テストと lint

```
npm test
npm run lint
```
