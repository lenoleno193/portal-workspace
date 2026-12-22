// 作り物（seed.js が入れたもの）だけを消す。既定は一覧を出すだけ。--yes のときだけ、写しを取ってから消す
// 使い方：APP_DATA_DIR=<置き場> node remove-sample.js [--yes] [--backup-to <写し先>]
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from './db.js';
import { backup } from './backup.js';
import { PROVIDERS, LAB_ITEMS, LABS } from './seed.js';

const SAMPLE_PREFIX = 'sample-';
const marks = (list) => list.map(() => '?').join(',') || 'NULL';
const rows = (db, sql, ...args) => db.prepare(sql).all(...args);
const idsOf = (list) => list.map((r) => r.id);

// 消す予定の id を集める（何も変えない）
export function plan(db) {
  const providerNames = PROVIDERS.map((p) => p.name);
  const providers = idsOf(
    rows(db, `SELECT id FROM providers WHERE name IN (${marks(providerNames)})`, ...providerNames),
  );
  const templates = idsOf(
    rows(db, `SELECT id FROM templates WHERE provider_id IN (${marks(providers)})`, ...providers),
  );
  const images = idsOf(
    rows(
      db,
      `SELECT id FROM images WHERE template_id IN (${marks(templates)}) OR file LIKE ?`,
      ...templates,
      `${SAMPLE_PREFIX}%`,
    ),
  );
  const byProviderOrImage = (table) =>
    idsOf(
      rows(
        db,
        `SELECT id FROM ${table} WHERE provider_id IN (${marks(providers)}) OR image_id IN (${marks(images)})`,
        ...providers,
        ...images,
      ),
    );
  const appointments = byProviderOrImage('appointments');
  const fees = byProviderOrImage('fees');
  const medicines = byProviderOrImage('medicines');

  // 採血結果：作り物の画像につながるもの、または作り物の項目・日付・値がそのまま一致するもの
  const labSet = new Set(
    idsOf(rows(db, `SELECT id FROM lab_results WHERE image_id IN (${marks(images)})`, ...images)),
  );
  for (const lab of LABS) {
    LAB_ITEMS.forEach((item, n) => {
      const hit = rows(
        db,
        `SELECT r.id FROM lab_results r JOIN lab_items i ON i.id = r.lab_item_id
         WHERE i.name = ? AND r.date = ? AND r.value = ?`,
        item.name,
        lab.date,
        String(lab.values[n]),
      );
      for (const r of hit) labSet.add(r.id);
    });
  }
  const labResults = [...labSet];

  // 検査項目：作り物の名前で、残る採血結果・残るテンプレートが使っていないものだけ
  const usedByTemplate = new Set();
  for (const t of rows(db, 'SELECT id, fields FROM templates')) {
    if (templates.includes(t.id)) continue;
    try {
      for (const f of JSON.parse(t.fields)) {
        if (typeof f.labItemId === 'number') usedByTemplate.add(f.labItemId);
      }
    } catch {
      // 読めないテンプレートがあるときは、念のため全部の項目を残す
      for (const i of rows(db, 'SELECT id FROM lab_items')) usedByTemplate.add(i.id);
    }
  }
  const usedByResult = new Set(
    rows(db, 'SELECT id, lab_item_id FROM lab_results')
      .filter((r) => !labSet.has(r.id))
      .map((r) => r.lab_item_id),
  );
  const itemNames = LAB_ITEMS.map((i) => i.name);
  const sampleItems = idsOf(
    rows(db, `SELECT id FROM lab_items WHERE name IN (${marks(itemNames)})`, ...itemNames),
  );
  const labItems = sampleItems.filter((id) => !usedByResult.has(id) && !usedByTemplate.has(id));

  // 通院：消す予約・料金・採血結果がつながっていたもの
  const visitCandidates = new Set();
  for (const [table, ids] of [
    ['appointments', appointments],
    ['fees', fees],
    ['lab_results', labResults],
    ['medicines', medicines],
  ]) {
    for (const r of rows(db, `SELECT visit_id FROM ${table} WHERE id IN (${marks(ids)})`, ...ids)) {
      if (r.visit_id !== null) visitCandidates.add(r.visit_id);
    }
  }
  return {
    providers,
    templates,
    images,
    appointments,
    fees,
    medicines,
    labResults,
    labItems,
    keptItems: sampleItems.length - labItems.length,
    visitCandidates: [...visitCandidates],
  };
}

// 消した後に空になる通院（予約・料金・採血結果のどれも残らないもの）
function emptyVisits(db, p) {
  const gone = {
    appointments: p.appointments,
    fees: p.fees,
    lab_results: p.labResults,
    medicines: p.medicines,
  };
  const remains = (table, visit) =>
    rows(db, `SELECT id FROM ${table} WHERE visit_id = ?`, visit).some(
      (r) => !gone[table].includes(r.id),
    );
  return p.visitCandidates.filter(
    (v) =>
      !remains('appointments', v) &&
      !remains('fees', v) &&
      !remains('lab_results', v) &&
      !remains('medicines', v),
  );
}

// 一覧用の数え方
export function summarize(db) {
  const p = plan(db);
  return {
    出し手: p.providers.length,
    テンプレート: p.templates.length,
    '画像の記録（写真のファイルは消さない）': p.images.length,
    予約: p.appointments.length,
    料金: p.fees.length,
    薬: p.medicines.length,
    採血結果: p.labResults.length,
    検査項目: p.labItems.length,
    '残す検査項目（本物が使用）': p.keptItems,
    空になる通院: emptyVisits(db, p).length,
  };
}

const del = (db, table, ids) => {
  if (ids.length) db.prepare(`DELETE FROM ${table} WHERE id IN (${marks(ids)})`).run(...ids);
};

// 消す。1 つのトランザクション。失敗したら元に戻して例外を投げる
export function removeSample(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const p = plan(db);
    const visits = emptyVisits(db, p);
    del(db, 'medicines', p.medicines);
    del(db, 'lab_results', p.labResults);
    del(db, 'fees', p.fees);
    del(db, 'appointments', p.appointments);
    del(db, 'images', p.images);
    del(db, 'templates', p.templates);
    del(db, 'providers', p.providers);
    del(db, 'lab_items', p.labItems);
    del(db, 'visits', visits);
    db.exec('COMMIT');
    return { ...p, visits };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const openExisting = (file) => {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
};

// 実行本体。yes でないときは一覧だけ（何も変えない）
export function run(dataDir, { yes = false, backupTo, now = new Date() } = {}) {
  const file = path.join(dataDir, DB_FILE);
  if (!existsSync(file)) throw new Error('データベースが見つかりません');
  const lines = [
    yes ? '消す対象：' : '消す予定（まだ消していません。消すときは --yes をつけます）：',
  ];
  const db = openExisting(file);
  try {
    for (const [k, v] of Object.entries(summarize(db))) lines.push(`  ${k}：${v}`);
  } finally {
    db.close();
  }
  if (!yes) return lines;

  const abs = path.resolve(dataDir);
  const root = backupTo ?? path.join(path.dirname(abs), `${path.basename(abs)}-backup`);
  lines.push(`消す前の写しを取りました：${backup(dataDir, root, now)}`);
  const target = openExisting(file);
  try {
    removeSample(target);
  } finally {
    target.close();
  }
  lines.push('作り物を消しました');
  return lines;
}

// コマンドとして動かしたとき
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dataDir = process.env.APP_DATA_DIR;
  if (!dataDir) {
    console.error('APP_DATA_DIR（データの置き場）を指定してください');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const at = args.indexOf('--backup-to');
  try {
    const options = { yes: args.includes('--yes'), backupTo: at >= 0 ? args[at + 1] : undefined };
    console.log(run(dataDir, options).join('\n'));
  } catch (err) {
    console.error(`消せませんでした：${err.message}`);
    process.exit(1);
  }
}
