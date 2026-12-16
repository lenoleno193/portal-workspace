// テスト用の偽物の release。history.log に、本物と同じ形の「成功」「失敗」の行を書くだけ
// 使い方：node fake-release.js <リポジトリ> <履歴の置き場> <成功|失敗|なし>
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const [repo, releases, result, ...extra] = process.argv.slice(2);
// 渡された引数（--app <id> など）と置き場を記録する（試験用）
if (process.env.FAKE_RELEASE_LOG) {
  appendFileSync(process.env.FAKE_RELEASE_LOG, `${JSON.stringify({ releases, extra })}\n`);
}
// 切り離して動くので、隠す指定が無いと Windows では git のたびに黒い窓が一瞬出る
const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, windowsHide: true })
  .toString()
  .trim();
const d = new Date();
const p = (n) => String(n).padStart(2, '0');
const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
mkdirSync(releases, { recursive: true });
const file = path.join(releases, 'history.log');
const name = `20261214-000000-${sha}`;
if (result === '成功') {
  appendFileSync(file, `${stamp} [release] 成功: ${name} が返事をしました（番号 8800）\n`);
} else if (result === '失敗') {
  appendFileSync(file, `${stamp} [release] 失敗: ${name} が 30 秒以内に返事をしません\n`);
  appendFileSync(file, `${stamp} [release] 前の版 x に戻しました（返事あり）\n`);
}
