// 試し用：画像 1 枚以上を読み取り、結果と、テンプレートの項目の提案を画面（標準出力）に出す。保存はしない
// 使い方：node try-read.js <画像のパス>...   （--describe を付けると、検査項目の意味の説明の案も出す）
import { readImage, describeItems } from './reader.js';
import { proposeFields } from './templates.js';
import { buildSummary } from './try-summary.js';

const args = process.argv.slice(2);
const describe = args.includes('--describe');
const files = args.filter((a) => a !== '--describe');
if (files.length === 0) {
  console.error('使い方：node try-read.js <画像のパス>... [--describe]');
  process.exit(1);
}
const results = [];
for (const file of files) {
  const r = await readImage(file);
  const out = { file: file.split('/').pop(), ...r };
  if (r.ok) {
    out.proposedFields = proposeFields(r);
    if (describe && r.kind === '採血結果') {
      out.descriptions = await describeItems(r.items.map((i) => i.name).filter(Boolean));
    }
  }
  console.log(JSON.stringify(out, null, 2));
  results.push(out);
}
console.log(buildSummary(results));
