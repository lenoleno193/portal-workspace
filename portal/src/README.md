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

| 名前               | 既定                       | 意味                                                                                 |
| ------------------ | -------------------------- | ------------------------------------------------------------------------------------ |
| PORT               | 8800                       | 待ち受けの番号                                                                       |
| REPO_DIR           | このリポジトリの最上位     | `projects/` と `portal/` を探す場所                                                  |
| PORTAL_DATA_DIR    | ~/.portal-data             | auth.json・sessions.json と会話（chats/）を置く場所                                  |
| CLAUDE_BIN         | ~/.local/bin/claude        | PM を呼ぶ claude の場所                                                              |
| PORTAL_GIT_PUSH    | （未設定＝push する）      | 0 なら資料の書き戻しで push しない                                                   |
| PORTAL_WORK_DIR    | ~/portal-work              | 直す担当の作業場所（worktree）を作る場所                                             |
| PORTAL_TRIAL_PORT  | 8801                       | 試作の番号                                                                           |
| PORTAL_RELEASE_CMD | sudo systemd-run …（下記） | 本番の入れ替えを切り離して動かす命令                                                 |
| PORTAL_RELEASES    | ~/portal-releases          | `history.log` のある場所（反映の結果を読む）                                         |
| PORTAL_NPM         | npm                        | 作業場所で `npm ci` / `npm test` / `npm run lint` を動かす命令（テストで差し替える） |

`GET /health` はログイン不要で `ok` を返します（見張り役用）。

ログインの状態（セッション）は `PORTAL_DATA_DIR/sessions.json`（権限 600）に保存し、再起動しても続きます。
保存するのは ID のハッシュと期限だけです。`auth.json` のパスワードを変えると、前のセッションは無効になります。

## PM と話す

プロジェクトの画面の「PM と話す」、または各画面下の「PM に相談」から、`/projects/<名前>/pm` を開きます。

- 発言は `claude -p`（`--model opus`）で PM に渡します。作業場所は REPO_DIR です。API は使いません。
- 会話の番号は `PORTAL_DATA_DIR/chats/<名前>.json` に、プロジェクトごとに 1 つ保存します。2 回目からは `--resume` で続けます。
- PM が書き換えてよいのは、そのプロジェクトの資料フォルダ（ポータルは `portal/docs`、ほかは `projects/<名前>/docs`）だけです。
- 返事のあと、資料フォルダに変更があれば、そこだけを commit して push します（`[<名前>] PM が資料を更新`）。結果は会話に 1 行出ます。
- 同じプロジェクトでは同時に 1 つだけ動かします。10 分で時間切れ。画面の「中止する」で止められます。
- テストでは CLAUDE_BIN に偽物の .js（test/fake-claude.js）を渡せます（.js は node で動かします）。
- 相談の画面は 2 秒ごとに様子を見ます。ログインが切れたら「ログインが切れました」、30 秒以上つながらなければ「ポータルにつながりません」と画面の上に出します。
- PM の呼び出しでログインが切れているときは、そう表示します（直し方は第 2 段）。

## 直す担当（第 2 段の最初の一歩）

PM は資料しか書けません。コードの直しが要るときは、PM が返事の最後に `[依頼]` … `[/依頼]` の塊で指示を書きます。
画面では、塊を除いた文の下に指示の本文と「直す担当に頼む」ボタンが出ます（対象はプロジェクト「ポータル」だけ。ほかは「次の段で」と出ます）。

```
頼む → 準備中 → 直している → 確かめている → 試作で確認待ち → 反映中 → 反映した
                   (claude -p・sonnet)  (npm test・npm run lint)   (8801 番)  (release.sh)
                失敗・やめた はどこからでも。終わったら作業場所と枝を片付ける
```

- 同時に動かす作業は全体で 1 つ。進んでいる間（確認待ち・反映中を含む）は、新しい依頼を断ります。
- 準備：REPO_DIR の今の HEAD から `git worktree add <PORTAL_WORK_DIR>/<id> -b task/<id>`、`portal/src` で `npm ci`。
- 直す：作業場所で `claude -p … --model sonnet`。許すのは読む・`portal/src` の書き換え・`npm test` / `npm run lint` / `npx prettier` だけ。20 分で時間切れ。
- 確かめる：ポータル自身が `npm test` と `npm run lint` を動かす。だめなら 1 回だけ、失敗の出力の末尾 3000 文字を付けて `--resume` で直させる。変更が無ければ失敗。
- コミットは `portal/src` だけ（`[portal] <指示の 1 行目>`）。
- 試作：作業場所の `node server.js` を `PORT=8801`（`PORTAL_TRIAL_PORT`）、`PORTAL_GIT_PUSH=0`、`CLAUDE_BIN=/bin/false`、本物の `auth.json` を写した置き場で起動し、`/health` を確かめてから「試作で確認待ち」にします。URL は今見ているページの Host に番号を付けたもの。動いている試作は 1 つだけ。
- 反映：試作を止める → main に `git merge --no-edit task/<id>`（ぶつかったら `merge --abort` して失敗）→ push → `PORTAL_RELEASE_CMD` で `release.sh` を切り離して動かし「反映中」。
  結果は `history.log` から、マージ後の HEAD（または作業のコミット）の短い番号を含む「成功」「失敗」の行を探して決めます。ポータルの起動時と、反映中の間は 5 秒ごと（と、状態を見に来たとき）に確かめ、5 分たっても無ければ「結果が分かりません。記録を見てください」。
- やめる：どの状態でも押せます（反映中だけは、もう main に入っているので押せません）。直す担当・試作を止め、作業場所・枝・`<id>-data` を消します。
- 作業は `PORTAL_DATA_DIR/tasks/<id>.json` に保存。ポータルが再起動したとき、途中だった作業は失敗にして片付けます（反映中は結果を読みに行きます）。
- `PORTAL_RELEASE_CMD` の `{id}` `{repo}` `{releases}` は置き換えられます。既定は
  `sudo systemd-run --quiet --collect --unit=portal-release-{id} --uid=lenon --setenv=HOME=/home/lenon {repo}/portal/deploy/release.sh`。
- テストでは偽の claude（`test/fake-claude.js`）・偽の npm（`test/fake-npm.js`）・偽の release（`test/fake-release.js`）と、一時の git リポジトリを使います。

## 使用率のメーター

ヘッダー（ログイン後の全画面）に、Claude の使用率（5 時間・週）を丸いメーターで出します。押すと、リセットの時刻（日本時間）と「今すぐ更新」の欄が開きます。

- 値は `claude -p`（`--model haiku`、約 800 トークン）を呼んで、出力の `rate_limit_event` の行から読みます。終了コードが 0 でなくても、その行があれば使います。
- **画面を見ている人がいるときだけ**呼びます（定期タイマーは無し）。画面か `GET /usage` が開かれたとき、値が 2 分より古い、またはリセットの時刻を過ぎた枠があれば、裏で 1 回取り直します。
- 同時に動かすのは 1 つだけ。失敗していても、前の試みから 2 分たつまでは呼び直しません。手で更新する（`POST /usage/refresh`）ときも、前の試みから 15 秒以内は呼びません。時間切れは 60 秒。
- 失敗したら前の値を残し、画面に「取れませんでした」と出します。
- 最後の値は `PORTAL_DATA_DIR/usage.json` に保存し、再起動しても出ます（作業場所は `PORTAL_DATA_DIR`）。
- 画面の JS は `/usage.js`。30 秒ごと（取り直し中は 3 秒ごと）に `/usage` を見ます。タブが隠れている間は見に行きません。
- テストの `startServer` は、既定ではこの取り直しを切ります（偽の claude の呼び出し回数が狂わないように）。使うときは `usageOptions: { enabled: true }` を渡します。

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
