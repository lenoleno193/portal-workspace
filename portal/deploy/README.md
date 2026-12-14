# 開発ポータルの入れ方（版の入れ替えと見張り役）

ポータルは作業用の写し（`~/portal-workspace`）から直接動かさず、「版」として
`~/portal-releases/<日時>-<コミット番号>/` にコピーして動かします。`~/portal-releases/current` が今の版です。
資料やプロジェクトは、従来どおり `REPO_DIR=~/portal-workspace` を見ます。

```
~/portal-workspace/portal/src ──release.sh──> ~/portal-releases/<版>/   （3 つ残す）
                                                 ^
                              current ───────────┘   ← portal-dev が動かす
watchdog.sh（1 分ごと）: /health が 3 回続けてだめなら current を 1 つ前に戻す
```

## 初めて入れる

```
cd ~/portal-workspace && git pull
chmod +x portal/deploy/release.sh portal/deploy/watchdog.sh
sudo cp portal/deploy/systemd/portal-dev.service /etc/systemd/system/
sudo cp portal/deploy/systemd/portal-watchdog.service portal/deploy/systemd/portal-watchdog.timer /etc/systemd/system/
sudo systemctl daemon-reload
portal/deploy/release.sh          # 最初の版をつくる（この時点では古い設定のサービスが動いたまま）
sudo systemctl restart portal-dev # 新しい portal-dev.service（current から動かす）で起動
curl -s http://127.0.0.1:8800/health
sudo systemctl enable --now portal-watchdog.timer
```

先に `systemctl cat portal-dev` で今の設定を控えておくと、戻したいときに安心です。

## 版を入れ替える

PM が資料を push した作業用の写しで、次を実行します。

```
cd ~/portal-workspace && git pull
portal/deploy/release.sh
```

返事が 30 秒以内に来なければ、前の版に自動で戻って終了コード 1 で終わります。
`--port 番号` で確かめる番号を変えられます。環境変数 `PORTAL_RELEASES`（置き場）、`PORTAL_SERVICE`（サービス名）で試験用に切り替えられます。

## 画面の「本番に反映」から入れ替える

直す担当の作業を「本番に反映」で押すと、ポータルが main にマージしたあと `release.sh` を動かします。
`release.sh` はポータル自身（portal-dev）を再起動するので、ポータルの子プロセスにはしません。
`PORTAL_RELEASE_CMD`（既定は `sudo systemd-run --quiet --collect --unit=portal-release-<id> --uid=lenon --setenv=HOME=/home/lenon <REPO_DIR>/portal/deploy/release.sh`）で、systemd の別のユニットとして切り離して動かします。

- sudo がパスワードなしで `systemd-run` を使えること（ユーザー lenon）が前提です。
- 結果は `~/portal-releases/history.log`（`PORTAL_RELEASES` で変更）の「成功」「失敗」の行を、ポータルが起動したあとに読んで画面に出します。
- 動いている最中の様子は `journalctl -u portal-release-<id>` でも見られます。

## 手で前の版に戻す

```
ls ~/portal-releases                       # 版の一覧（名前の順が古い順）
ln -sfn ~/portal-releases/<戻したい版> ~/portal-releases/current.tmp
mv -T ~/portal-releases/current.tmp ~/portal-releases/current
sudo systemctl restart portal-dev
```

## 見張り役を止める

```
sudo systemctl disable --now portal-watchdog.timer   # 見張り役そのものを止める
sudo systemctl stop portal-dev                       # ポータルを意図して止める（見張り役は何もしない）
```

ポータルを止めるだけなら、見張り役は `inactive` や `disabled` を見て何もしません。

## 記録の見方

```
tail -n 30 ~/portal-releases/history.log   # 入れ替えと見張り役の記録（1 行ずつ）
cat ~/portal-releases/watchdog.state       # 1 行目: 失敗の回数、2 行目: 戻し済みなら 1
journalctl -u portal-watchdog -n 20
```

見張り役が戻したあとも動かないときは、さらに前には戻さず、記録だけ残して待ちます。手で確かめてください。

## 試験（PC・Git Bash）

```
bash portal/deploy/test/run-tests.sh
```

systemctl・sudo・curl は偽物に差し替えます。Windows では symlink が作れないため、current を文字を書いたファイルにして試します。
