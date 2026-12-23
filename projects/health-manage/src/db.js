// データベース（1 ファイル）と写真のフォルダ。どちらも APP_DATA_DIR の下だけに置く
// Node 標準の node:sqlite を使う。日付は西暦（YYYY-MM-DD）で持つ
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DB_FILE = 'health.db';
export const PHOTO_DIR = 'photos';

// 設計書 11 節の 8 つの表。なければ作る
export const TABLES = [
  'providers',
  'templates',
  'images',
  'visits',
  'appointments',
  'fees',
  'lab_items',
  'lab_results',
  'medicines',
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS providers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY,
  provider_id INTEGER NOT NULL REFERENCES providers(id),
  paper_kind TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS images (
  id INTEGER PRIMARY KEY,
  file TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  template_id INTEGER REFERENCES templates(id),
  paper_date TEXT NOT NULL,
  rotate INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER REFERENCES visits(id),
  date TEXT NOT NULL,
  time TEXT NOT NULL DEFAULT '',
  provider_id INTEGER NOT NULL REFERENCES providers(id),
  department TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  image_id INTEGER REFERENCES images(id)
);
CREATE TABLE IF NOT EXISTS fees (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER REFERENCES visits(id),
  date TEXT NOT NULL,
  provider_id INTEGER NOT NULL REFERENCES providers(id),
  amount INTEGER NOT NULL,
  image_id INTEGER REFERENCES images(id)
);
CREATE TABLE IF NOT EXISTS lab_items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  unit TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  aliases TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS lab_results (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER REFERENCES visits(id),
  date TEXT NOT NULL,
  lab_item_id INTEGER NOT NULL REFERENCES lab_items(id),
  value TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  low REAL,
  high REAL,
  judgement TEXT NOT NULL DEFAULT 'なし' CHECK (judgement IN ('高い', '低い', 'なし')),
  image_id INTEGER REFERENCES images(id)
);
CREATE TABLE IF NOT EXISTS medicines (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER REFERENCES visits(id),
  date TEXT NOT NULL,
  provider_id INTEGER NOT NULL REFERENCES providers(id),
  prescriber TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  dose TEXT NOT NULL DEFAULT '',
  usage TEXT NOT NULL DEFAULT '',
  days TEXT NOT NULL DEFAULT '',
  effect TEXT NOT NULL DEFAULT '',
  caution TEXT NOT NULL DEFAULT '',
  effect_summary TEXT NOT NULL DEFAULT '',
  caution_summary TEXT NOT NULL DEFAULT '',
  effect_edited INTEGER NOT NULL DEFAULT 0,
  caution_edited INTEGER NOT NULL DEFAULT 0,
  image_id INTEGER REFERENCES images(id)
);
CREATE INDEX IF NOT EXISTS idx_medicines_image ON medicines(image_id);
CREATE INDEX IF NOT EXISTS idx_appointments_date ON appointments(date);
CREATE INDEX IF NOT EXISTS idx_fees_date ON fees(date);
CREATE INDEX IF NOT EXISTS idx_lab_results_item_date ON lab_results(lab_item_id, date);
`;

// 写真のフォルダとデータベースを用意して、開いたデータベースを返す
export function openDb(dataDir) {
  mkdirSync(path.join(dataDir, PHOTO_DIR), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, DB_FILE));
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  // 以前のデータベースには、写真の回転の列を足す
  if (
    !db
      .prepare('PRAGMA table_info(images)')
      .all()
      .some((c) => c.name === 'rotate')
  ) {
    db.exec('ALTER TABLE images ADD COLUMN rotate INTEGER NOT NULL DEFAULT 0');
  }
  // 以前のデータベースには、薬の注意事項の列を足す
  if (
    !db
      .prepare('PRAGMA table_info(medicines)')
      .all()
      .some((c) => c.name === 'caution')
  ) {
    db.exec("ALTER TABLE medicines ADD COLUMN caution TEXT NOT NULL DEFAULT ''");
  }
  // 以前のデータベースには、効き目・注意事項の要約と、手で直した印の列を足す（今ある文は「全文」のまま）
  const medCols = db
    .prepare('PRAGMA table_info(medicines)')
    .all()
    .map((c) => c.name);
  for (const [col, def] of [
    ['effect_summary', "TEXT NOT NULL DEFAULT ''"],
    ['caution_summary', "TEXT NOT NULL DEFAULT ''"],
    ['effect_edited', 'INTEGER NOT NULL DEFAULT 0'],
    ['caution_edited', 'INTEGER NOT NULL DEFAULT 0'],
  ]) {
    if (!medCols.includes(col)) db.exec(`ALTER TABLE medicines ADD COLUMN ${col} ${def}`);
  }
  return db;
}

// 表に 1 行でも入っているか
export function hasAnyData(db) {
  return TABLES.some((t) => db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get() !== undefined);
}
