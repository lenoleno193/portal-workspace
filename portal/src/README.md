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

| 名前                | 既定                       | 意味                                                                                       |
| ------------------- | -------------------------- | ------------------------------------------------------------------------------------------ |
| PORT                | 8800                       | 待ち受けの番号                                                                             |
| REPO_DIR            | このリポジトリの最上位     | `projects/` と `portal/` を探す場所                                                        |
| PORTAL_DATA_DIR     | ~/.portal-data             | auth.json・sessions.json と会話（chats/）を置く場所                                        |
| CLAUDE_BIN          | ~/.local/bin/claude        | PM を呼ぶ claude の場所                                                                    |
| PORTAL_GIT_PUSH     | （未設定＝push する）      | 0 なら資料の書き戻しで push しない                                                         |
| PORTAL_WORK_DIR     | ~/portal-work              | 直す担当の作業場所（worktree）を作る場所                                                   |
| PORTAL_TRIAL_PORT   | 8801                       | 試作の番号                                                                                 |
| PORTAL_RELEASE_CMD  | sudo systemd-run …（下記） | 本番の入れ替えを切り離して動かす命令                                                       |
| PORTAL_RELEASES     | ~/portal-releases          | `history.log` のある場所（反映の結果を読む）                                               |
| PORTAL_APP_RELEASES | ~/app-releases             | アプリの版の置き場（`<id>/history.log` を読む。`<id>/current` があれば動いているとみなす） |
| PORTAL_NPM          | npm                        | 作業場所で `npm ci` / `npm test` / `npm run lint` を動かす命令（テストで差し替える）       |

`GET /health` はログイン不要で `ok` を返します（見張り役用）。
`GET /api/session` は、ログイン済みなら 204、そうでなければ 401 を返します（リダイレクトなし・`Cache-Control: no-store`）。アプリが、届いた印をポータルに確かめに来る入口です。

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
画面では、塊を除いた文の下に指示の本文と「直す担当に頼む」ボタンが出ます（対象はポータルと、名前の正しい `projects/<id>` のどれでも）。
直す対象（フォルダ・コミットの見出し・版の置き場など）は `target.js` の `fixTarget(id)` 1 か所で決めます。

```
頼む → 準備中 → 直している → 確かめている → 試作で確認待ち → 反映中 → 反映した
                   (claude -p・sonnet)  (npm test・npm run lint)   (8801 番)  (release.sh)
                失敗・やめた はどこからでも。終わったら作業場所と枝を片付ける
```

- 同時に動かす作業は全体で 1 つ。進んでいる間（確認待ち・反映中を含む）は、新しい依頼を断ります。
- 準備：REPO_DIR の今の HEAD から `git worktree add <PORTAL_WORK_DIR>/<id> -b task/<id>`、`portal/src` で `npm ci`。
- 直す：作業場所で `claude -p … --model sonnet`。許すのは読む・対象の src（ポータルは `portal/src`）の書き換え・`npm test` / `npm run lint` / `npx prettier` だけ。20 分で時間切れ。
- 確かめる：ポータル自身が `npm test` と `npm run lint` を動かす。だめなら 1 回だけ、失敗の出力の末尾 3000 文字を付けて `--resume` で直させる。変更が無ければ失敗。
- コミットは `portal/src` だけ（`[portal] <指示の 1 行目>`）。
- 試作：作業場所の `node server.js` を `PORT=8801`（`PORTAL_TRIAL_PORT`）、`PORTAL_GIT_PUSH=0`、`CLAUDE_BIN=/bin/false`、本物の `auth.json` を写した置き場で起動し、`/health` を確かめてから「試作で確認待ち」にします。URL は今見ているページの Host に番号を付けたもの。動いている試作は 1 つだけ。
- 反映：試作を止める → main に `git merge --no-edit task/<id>`（ぶつかったら `merge --abort` して失敗）→ push → `PORTAL_RELEASE_CMD` で `release.sh` を切り離して動かし「反映中」。
  結果は `history.log` から、マージ後の HEAD（または作業のコミット）の短い番号を含む「成功」「失敗」の行を探して決めます。ポータルの起動時と、反映中の間は 5 秒ごと（と、状態を見に来たとき）に確かめ、5 分たっても無ければ「結果が分かりません。記録を見てください」。
- やめる：どの状態でも押せます（反映中だけは、もう main に入っているので押せません）。直す担当・試作を止め、作業場所・枝・`<id>-data` を消します。
- 作業は `PORTAL_DATA_DIR/tasks/<id>.json` に保存。ポータルが再起動したとき、途中だった作業は失敗にして片付けます（反映中は結果を読みに行きます）。
- `PORTAL_RELEASE_CMD` の `{id}` `{repo}` `{releases}` は置き換えられます。既定は
  `sudo systemd-run --quiet --collect --unit=portal-release-{id} --uid=lenon --setenv=HOME=/home/lenon {repo}/portal/deploy/release.sh`。
- **アプリ（`projects/<id>`）のとき**は、同じ流れで次のように変わります。
  - 直す場所は `projects/<id>/src`、コミットの見出しは `[<id>]`。直す担当が書けるのはその中だけ。`project.json` はポータルが書いた分だけをコミットし、直す担当が変えても元に戻して取り入れません。
  - 準備で `projects/<id>/src` が無ければ、作業場所に `portal/template/web/`（ひな形。ポータルの今の作業用の写しから読む）を写し、`app-info.json` に表示名を書き、`project.json` に `"app": {"kind": "web", "port": <番号>}` を足します。番号は全プロジェクトの `project.json` を見て、空いている最小（8810〜8899）。すでにあればそれを確かめて使います（整数・範囲・重なり）。ひな形のままで直す担当が何もしなかったときは「変更がありませんでした」で失敗です。src と `project.json` は 1 つのコミットに入ります。やめた・失敗したときは main に何も残りません。
  - `npm ci` / `npm test` / `npm run lint` / 試作には、`CLAUDE_CODE_OAUTH_TOKEN` と `ANTHROPIC_` で始まる環境変数を渡しません（claude を呼ぶときだけ残します）。
  - 試作は `projects/<id>/src` で `node server.js`。`PORT`（8801）、`APP_DATA_DIR`（作業用の空の置き場。本物のデータも `auth.json` も写しません）、`PORTAL_URL`・`PORTAL_PORT`・`PORTAL_COOKIE`（いま動いているポータルの実際の番号から）を渡します。
  - 反映は `PORTAL_RELEASE_CMD` に `--app <id>` を足して動かします（`{project}` を書けばその位置に入ります。シェルは通しません）。結果は `PORTAL_APP_RELEASES/<id>/history.log` から読みます。終わった作業と、動いている版があるプロジェクトの概要に「アプリを開く」（見ているホスト名＋`app.port`、別の窓）が出ます。
  - ログインはポータルのものを共用します（ひな形の `portal-login.js` が `/api/session` に確かめに来ます）。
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

## PC の画面（幅 1000px 以上）

スマホ・幅 1000px 未満の見た目は変えず、PC だけ 3 つの区画（左の列・真ん中・右の PM）を画面の高さいっぱいに置きます。ページ全体は縦に動かさず、区画（さらに枠）ごとに中だけ動きます。

- 左の列：名前、「作る｜使う」の切り替え（使うは準備中で押せない）、プロジェクトの一覧（作業の札つき。最後に「＋ 新規作成」。数が多いときは一覧だけが動く）、使用率メーター、ログアウト。一覧と札は、サーバーが `send` で画面の印（`<!--sideprojects:…-->`、`<!--pill:…-->`）を差し替えます。
- トップ（`/`）と一覧（`/projects`）は、PC では出しません。head の script が、前回のプロジェクト（`localStorage` の `portal:lastProject`。ページに書かれた一覧の id と合うときだけ）、無ければ一覧の先頭、1 つも無ければ `/projects/new` へ移します。スマホと、script が動かないときは、今までの画面が出ます。
- 真ん中：プロジェクト名・札とタブ「概要・資料・要望」（`/projects/<名前>`、`/projects/<名前>/docs?doc=…`、`/projects/<名前>/wishes`）。
  - 概要は 4 つの箱を 2 列に。長いときは箱の中だけ動きます。
  - 資料は左に一覧、右に中身（HTML は枠、Markdown はその場）で、それぞれ中だけ動きます。
  - 要望は、左に「要望を足す」「ためた要望」、右に「進んでいる作業」「済んだ要望」「作業の記録」。白い面の枠で、見出しは固定、中身だけが動きます（動けるときは上下に影）。閉じた枠は見出しだけになり、空きをほかの枠が使います。「選んだ要望をまとめて作る」は枠の上に固定です。
  - 真ん中が 660px より狭いときと、画面の高さが 600px 未満のときだけ、1 列にして区画全体が動きます。
- 右：そのプロジェクト（ポータルの画面ではポータル）の PM を、`/projects/<名前>/pm?embed=1&from=…` の枠で置きます。幅 1000px 未満では枠を読み込みません。
  - 埋め込みの形（`embed=1`）は、帯・左の列がなく、送信・中止・札のボタンの POST（action に `?embed=1`）のあとも同じ形で返ります。上は「PM との相談＋プロジェクト名」。要望の画面では、同じ作業の札があるので右では出しません。
  - 資料へのリンクは上の窓の「資料」タブ、「試作を開く」は別の窓。ログインが切れたら上の窓ごとログイン画面へ移ります。
  - 書きかけの文は `sessionStorage` に残り、真ん中の画面を切り替えても消えません。
  - 真ん中との間の線は、つかんで左右に動かせます（PM 300px 以上・真ん中 420px 以上）。ダブルクリックで元の幅、`role="separator"` で左右の矢印は 16px ずつ。動かす間は枠（PM・資料）がマウスを奪いません。幅は `localStorage` の `portal:pmw` に覚え、head の script が描く前に当てます。
- `/projects/<名前>/pm` を直接開いたときは、右の区画と線は出さず、会話を幅 800px で中央に置きます。
- 枠の中の動きは `::details-content` を使うので、新しめのブラウザ（Chrome 131 以降など）が前提です。
