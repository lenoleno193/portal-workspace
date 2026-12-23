// すでに保存したお薬リストの画像を読み直して、薬の一覧に入れる（画像ごとに、その画像の薬を入れ替える）
// 使い方：APP_DATA_DIR=<置き場> node reread-medicines.js [画像の番号...]   （番号なしは、お薬リストの画像すべて）
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DB_FILE, openDb } from './db.js';
import { readImage } from './reader.js';
import { listMedicineImages, rereadMedicineImage } from './medicines.js';

export async function rereadAll(dataDir, ids = [], read = readImage) {
  const db = openDb(dataDir);
  const lines = [];
  try {
    const targets = listMedicineImages(db).filter((i) => ids.length === 0 || ids.includes(i.id));
    if (targets.length === 0) lines.push('お薬リストの画像がありません');
    for (const t of targets) {
      const r = await rereadMedicineImage(db, dataDir, t.id, read);
      lines.push(
        r.ok
          ? `画像 ${t.id}（${t.date}）：薬 ${r.count} 件、空のまま残った欄 ${r.empty} 件`
          : `画像 ${t.id}（${t.date}）：失敗（${r.error}）`,
      );
    }
  } finally {
    db.close();
  }
  return lines;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dataDir = process.env.APP_DATA_DIR;
  if (!dataDir || !existsSync(path.join(dataDir, DB_FILE))) {
    console.error('APP_DATA_DIR（データの置き場）にデータベースが見つかりません');
    process.exit(1);
  }
  const ids = process.argv
    .slice(2)
    .map(Number)
    .filter((n) => Number.isInteger(n));
  console.log((await rereadAll(dataDir, ids)).join('\n'));
}
