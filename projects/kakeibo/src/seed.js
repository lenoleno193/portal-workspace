// サンプルデータ（作り物）を APP_DATA_DIR に入れる。置き場にデータがすでにあるときは何もしない
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 1〜2 か月ぶん。[名前, 種類, 全体の額, 日付, 分類, 子...]。子の合計は親の額に収まる
// 作り物の 2 人。人ごとに項目が分かれる（並びは作った順）
const HOME = [
  [
    '11月の給料',
    'income',
    280000,
    '2026-11-25',
    '給料',
    ['家賃', 'expense', 80000, '2026-11-27', '住まい'],
    [
      '食費',
      'expense',
      45000,
      '2026-11-30',
      '食べもの',
      ['スーパー', 'expense', 32000, '2026-11-30', '食べもの'],
      ['外食', 'expense', 9000, '2026-11-22', '食べもの'],
    ],
    ['光熱費', 'expense', 15000, '2026-11-28', '住まい'],
  ],
  [
    '12月の給料',
    'income',
    280000,
    '2026-12-25',
    '給料',
    ['家賃', 'expense', 80000, '2026-12-27', '住まい'],
    [
      '食費',
      'expense',
      45000,
      '2026-12-30',
      '食べもの',
      ['スーパー', 'expense', 30000, '2026-12-05', '食べもの'],
    ],
  ],
  [
    '冬のボーナス',
    'income',
    150000,
    '2026-12-10',
    'ボーナス',
    [
      '旅行',
      'expense',
      60000,
      '2026-12-15',
      '楽しみ',
      ['宿', 'expense', 40000, '2026-12-15', '楽しみ'],
    ],
  ],
  ['スマホ代', 'expense', 3000, '2026-12-03', '通信'],
];

const PARENTS = [
  [
    '11月のお小遣い',
    'income',
    60000,
    '2026-11-20',
    '仕送り',
    ['本', 'expense', 6000, '2026-11-23', '楽しみ'],
    ['交通費', 'expense', 12000, '2026-11-30', '移動'],
  ],
  [
    '12月のお小遣い',
    'income',
    60000,
    '2026-12-20',
    '仕送り',
    ['交通費', 'expense', 12000, '2026-12-28', '移動'],
  ],
  ['冬の服', 'expense', 8000, '2026-12-12', '服'],
];

const SAMPLE = [
  ['わが家', HOME],
  ['実家', PARENTS],
];

function flatten(rows, parentId, personId, out) {
  for (const [name, kind, amount, date, category, ...kids] of rows) {
    const id = randomUUID();
    out.push({ id, name, kind, amount, date, category, memo: '', parentId, personId });
    flatten(kids, id, personId, out);
  }
  return out;
}

// 置き場が空のときだけ入れる。入れたら true、何もしなかったら false
export async function seed(dataDir, now = new Date()) {
  if (!dataDir) return false;
  if ((await readdir(dataDir)).length > 0) return false;
  const file = path.join(dataDir, 'kakeibo.json');
  const people = [];
  const items = [];
  for (const [name, rows] of SAMPLE) {
    const person = { id: randomUUID(), name };
    people.push(person);
    flatten(rows, null, person.id, items);
  }
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify({ updatedAt: now.toISOString(), people, items }, null, 2), {
    mode: 0o600,
  });
  await rename(tmp, file);
  return true;
}

// `node seed.js` で直接動かしたときだけ、APP_DATA_DIR に入れる（import したときは動かない）
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dataDir = process.env.APP_DATA_DIR;
  if (!dataDir) {
    console.error('APP_DATA_DIR（データの置き場）を指定してください');
    process.exit(1);
  }
  await mkdir(dataDir, { recursive: true });
  const done = await seed(dataDir);
  console.log(done ? 'サンプルを入れました' : 'データがあるので入れませんでした');
}
