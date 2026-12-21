// テスト用の偽物の npm。cwd の value.txt に bad があれば npm test が落ち、lint-ng があれば lint が落ちる
// ci は、.gitignore があるときだけ node_modules を作る（本物と同じく、ひな形を写したあとに増える）
import { readFileSync, existsSync, appendFileSync, mkdirSync, writeFileSync } from 'node:fs';

const [cmd, sub] = process.argv.slice(2);
// FAKE_NPM_LOG：呼ばれた命令と、合言葉が渡っているか（試験用）
if (process.env.FAKE_NPM_LOG) {
  const secret = Object.keys(process.env).some(
    (k) => k === 'CLAUDE_CODE_OAUTH_TOKEN' || k.startsWith('ANTHROPIC_'),
  );
  appendFileSync(
    process.env.FAKE_NPM_LOG,
    `${JSON.stringify({ cmd, sub, cwd: process.cwd(), secret })}\n`,
  );
}
// run try：試作の「実行」の真似。cwd の try-mode.txt で動きを選ぶ（slow／fail／big）。引数・環境を記録する
if (cmd === 'run' && sub === 'try') {
  const mode = existsSync('try-mode.txt') ? readFileSync('try-mode.txt', 'utf8').trim() : '';
  const args = process.argv.slice(2);
  if (process.env.FAKE_NPM_LOG) {
    appendFileSync(
      process.env.FAKE_NPM_LOG,
      `${JSON.stringify({
        cmd,
        sub,
        tryArgs: args.slice(args.indexOf('--') + 1),
        appDataDir: process.env.APP_DATA_DIR,
        portalKeys: Object.keys(process.env).filter((k) => k.startsWith('PORTAL_')),
        secret: Object.keys(process.env).some(
          (k) => k === 'CLAUDE_CODE_OAUTH_TOKEN' || k.startsWith('ANTHROPIC_'),
        ),
        home: process.env.HOME,
        hasPath: Boolean(process.env.PATH),
      })}\n`,
    );
  }
  if (mode === 'slow') await new Promise((resolve) => setTimeout(resolve, 30000));
  console.log(mode === 'big' ? `${'a'.repeat(9000)}END` : `try-out ${args.slice(3).join(' ')}`);
  console.error('try-err');
  process.exit(mode === 'fail' ? 1 : 0);
}
if (cmd === 'ci' && existsSync('.gitignore')) {
  mkdirSync('node_modules/y', { recursive: true });
  writeFileSync('node_modules/y/i.js', 'y');
}
const value = existsSync('value.txt') ? readFileSync('value.txt', 'utf8') : '';
if (cmd === 'test' && value.includes('bad')) {
  console.log('テスト失敗：value.txt に bad が入っています');
  process.exit(1);
}
if (cmd === 'run' && sub === 'lint' && value.includes('lint-ng')) {
  console.log('lint 失敗：lint-ng');
  process.exit(1);
}
process.exit(0);
