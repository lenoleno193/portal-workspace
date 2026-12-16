// テスト用の偽物の claude。受け取った引数を FAKE_LOG に記録し、決まった JSON を返す
// FAKE_MODE：ok（既定）／slow（長く待つ）／fail（失敗）／login（ログイン切れ）
// FAKE_WRITE：「相対パス」を , で区切って渡すと、そのファイルを作る（資料や portal/src の書き換えの真似）
// FAKE_TASK_WRITE：直す担当（--model sonnet）のときだけ書くファイル（FAKE_WRITE は PM のとき用）
// FAKE_TASK_MODE：直す担当のときだけ使う FAKE_MODE
// FAKE_CONTENT：書くファイルの中身（既定は「書き換えた」）
// FAKE_REPLY：PM（--model opus）の返事の本文を決める（[依頼] の塊を返したいとき）
// 使用率の確認（--output-format stream-json で呼ばれたとき）：FAKE_USAGE（出力の全文。無ければ 6% と 22%）、FAKE_USAGE_EXIT（終了コード）
// FAKE_MODE=badfirst：最初の呼び出しでは中身を bad にして書き、--resume のときは good2 にして書く（1 回目はテストが落ちる版）
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(args)}\n`);
// FAKE_ENV_LOG：合言葉が渡っているか（直す担当には渡す）
if (process.env.FAKE_ENV_LOG) {
  const hasToken = Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN);
  appendFileSync(process.env.FAKE_ENV_LOG, `${JSON.stringify({ hasToken })}\n`);
}

if (args.includes('stream-json')) {
  const win = (u, r) => ({ utilization: u, resetsAt: r, status: 'allowed' });
  const event = {
    type: 'rate_limit_event',
    rate_limit_info: {
      status: 'allowed',
      unifiedWindows: { five_hour: win(0.06, 1797341400), seven_day: win(0.22, 1797760800) },
    },
  };
  const lines = [{ type: 'system', subtype: 'init' }, event, { type: 'result', result: '1' }];
  process.stdout.write(
    process.env.FAKE_USAGE ?? `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`,
  );
  process.exit(Number(process.env.FAKE_USAGE_EXIT ?? 0));
}

const isTask = args.includes('sonnet'); // 直す担当の呼び出し
const mode = (isTask && process.env.FAKE_TASK_MODE) || process.env.FAKE_MODE || 'ok';
const resumeAt = args.indexOf('--resume');
const sessionId = resumeAt >= 0 ? args[resumeAt + 1] : 'sess-1';
const out = (obj) => process.stdout.write(JSON.stringify(obj));

const content =
  mode === 'badfirst'
    ? resumeAt >= 0
      ? 'good2'
      : 'bad'
    : (process.env.FAKE_CONTENT ?? '書き換えた\n');
const writes = isTask ? process.env.FAKE_TASK_WRITE : process.env.FAKE_WRITE;
for (const rel of (writes ?? '').split(',').filter(Boolean)) {
  mkdirSync(path.dirname(rel), { recursive: true });
  writeFileSync(rel, content);
}

if (mode === 'slow') {
  setTimeout(() => out({ is_error: false, result: '遅い返事', session_id: sessionId }), 30000);
} else if (mode === 'fail') {
  process.stderr.write('something broke\n');
  process.exit(1);
} else if (mode === 'login') {
  out({
    is_error: true,
    result: 'Invalid API key · Please run /login (OAuth token expired)',
    session_id: sessionId,
  });
  process.exit(1);
} else {
  const reply = args.includes('opus') && process.env.FAKE_REPLY;
  out({ is_error: false, result: reply || `返事：${args[1]}`, session_id: sessionId });
}
