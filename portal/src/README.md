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

| 名前            | 既定                   | 意味                                 |
| --------------- | ---------------------- | ------------------------------------ |
| PORT            | 8800                   | 待ち受けの番号                       |
| REPO_DIR        | このリポジトリの最上位 | `projects/` と `portal/` を探す場所  |
| PORTAL_DATA_DIR | ~/.portal-data         | auth.json と会話（chats/）を置く場所 |
| CLAUDE_BIN      | ~/.local/bin/claude    | PM を呼ぶ claude の場所              |
| PORTAL_GIT_PUSH | （未設定＝push する）  | 0 なら資料の書き戻しで push しない   |

`GET /health` はログイン不要で `ok` を返します（見張り役用）。

## PM と話す

プロジェクトの画面の「PM と話す」、または各画面下の「PM に相談」から、`/projects/<名前>/pm` を開きます。

- 発言は `claude -p`（`--model opus`）で PM に渡します。作業場所は REPO_DIR です。API は使いません。
- 会話の番号は `PORTAL_DATA_DIR/chats/<名前>.json` に、プロジェクトごとに 1 つ保存します。2 回目からは `--resume` で続けます。
- PM が書き換えてよいのは、そのプロジェクトの資料フォルダ（ポータルは `portal/docs`、ほかは `projects/<名前>/docs`）だけです。
- 返事のあと、資料フォルダに変更があれば、そこだけを commit して push します（`[<名前>] PM が資料を更新`）。結果は会話に 1 行出ます。
- 同じプロジェクトでは同時に 1 つだけ動かします。10 分で時間切れ。画面の「中止する」で止められます。
- テストでは CLAUDE_BIN に偽物の .js（test/fake-claude.js）を渡せます（.js は node で動かします）。
- ログインが切れているときは、そう表示します（直し方は第 2 段）。

## プロジェクトを起こす

一覧の「新しいプロジェクトを起こす」（`/projects/new`）から、フォルダ名・表示名・思いつきを入れます。

- フォルダ名は英小文字・数字・ハイフン（先頭は英小文字、2〜40 文字）。`portal` と、すでにある名前は使えません。入力を間違えたときは、入れた内容を残して理由を出します。
- `projects/<フォルダ名>/` に `project.json`（表示名と作った日時）と `docs/.gitkeep` だけを作ります。`src/` は作りません。
- その 2 つだけを commit して（`[<フォルダ名>] プロジェクトを起こす`）、PORTAL_GIT_PUSH が 0 でなければ push します。PM の書き戻しと同じ順番待ちを使います。
- そのあと、思いつきを最初の発言として PM に送り、PM の画面へ移ります。
- 一覧とプロジェクトの画面は、`project.json` の表示名を使います（無い・壊れているときはフォルダ名）。

## テストと lint

```
npm test
npm run lint
```
