// テスト用の偽物の claude。受け取った引数を FAKE_LOG に記録し、決まった JSON を返す
// FAKE_MODE：ok（既定）／slow（長く待つ）／fail（失敗）／login（ログイン切れ）
// FAKE_WRITE：「相対パス」を , で区切って渡すと、そのファイルを作る（資料の書き換えの真似）
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(args)}\n`);

const mode = process.env.FAKE_MODE ?? 'ok';
const resumeAt = args.indexOf('--resume');
const sessionId = resumeAt >= 0 ? args[resumeAt + 1] : 'sess-1';
const out = (obj) => process.stdout.write(JSON.stringify(obj));

for (const rel of (process.env.FAKE_WRITE ?? '').split(',').filter(Boolean)) {
  mkdirSync(path.dirname(rel), { recursive: true });
  writeFileSync(rel, '書き換えた\n');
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
  out({ is_error: false, result: `返事：${args[1]}`, session_id: sessionId });
}
