// テスト用の偽物の npm。cwd の value.txt に bad があれば npm test が落ち、lint-ng があれば lint が落ちる
// ci は何もしない
import { readFileSync, existsSync } from 'node:fs';

const [cmd, sub] = process.argv.slice(2);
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
