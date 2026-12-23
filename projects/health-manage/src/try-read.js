// 試し用：画像 1 枚以上を読み取り、結果と、テンプレートの項目の提案を画面（標準出力）に出す。保存はしない
// 使い方：node try-read.js <画像のパス>...   （--describe を付けると、検査項目の意味の説明の案も出す）
import { readImage, describeItems, medicineKey } from './reader.js';
import { mergeMedicineText } from './medicines.js';
import { proposeFields } from './templates.js';
import { buildSummary } from './try-summary.js';

// --repeat=N を付けると、同じ画像を N 回続けて読み、再読み取りと同じ引き継ぎ（空で上書きしない）をして、
// 回ごとの薬の件数と空の欄の数を出す（お薬リスト用）
const args = process.argv.slice(2);
const describe = args.includes('--describe');
const repeat = Number(args.find((a) => a.startsWith('--repeat='))?.slice(9)) || 1;
const files = args.filter((a) => a !== '--describe' && !a.startsWith('--repeat='));
if (files.length === 0) {
  console.error('使い方：node try-read.js <画像のパス>... [--describe] [--repeat=回数]');
  process.exit(1);
}
const results = [];
for (const file of files) {
  let r = await readImage(file);
  let previous = new Map();
  for (let n = 1; n <= repeat && r.ok && r.kind === 'お薬リスト'; n++) {
    if (n > 1) r = await readImage(file);
    if (!r.ok) break;
    r.medicines = r.medicines.map((m) => mergeMedicineText(m, previous.get(medicineKey(m.name))));
    previous = new Map(r.medicines.map((m) => [medicineKey(m.name), m]));
    const empty =
      r.medicines.filter((m) => !m.effect).length + r.medicines.filter((m) => !m.caution).length;
    console.log(`${n} 回目：薬 ${r.medicines.length} 件、空の欄 ${empty} 件`);
  }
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
