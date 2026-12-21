// サンプルデータ（作り物）を APP_DATA_DIR のデータベースに入れる。データがすでにあれば何もしない
import { openDb, hasAnyData } from './db.js';

const PROVIDERS = [
  { name: 'サンプル総合病院', kind: '病院' },
  { name: 'サンプル薬局', kind: '薬局' },
];

const LAB_ITEMS = [
  { name: '総コレステロール', unit: 'mg/dL', aliases: ['T-CHO'], low: 120, high: 219 },
  { name: 'LDL コレステロール', unit: 'mg/dL', aliases: ['LDL-C'], low: 60, high: 139 },
  { name: 'ヘモグロビン', unit: 'g/dL', aliases: ['Hb'], low: 12.2, high: 15.2 },
];

const DESCRIPTIONS = {
  総コレステロール: '血液中の脂質の量の目安。くわしくは主治医に',
  'LDL コレステロール': '脂質の一種の量の目安。くわしくは主治医に',
  ヘモグロビン: '血液の赤い成分の量の目安。くわしくは主治医に',
};

// 日付 → 項目ごとの値
const LABS = [
  { date: '2026-11-05', values: [212, 145, 12.1] },
  { date: '2026-12-03', values: [205, 138, 12.5] },
];

// 予約（病院）。金額は料金（病院・薬局）
const APPOINTMENTS = [
  { date: '2026-11-05', time: '10:30', department: '内科', note: '定期の診察' },
  { date: '2026-12-03', time: '09:00', department: '内科', note: '採血の結果説明' },
  { date: '2027-01-14', time: '10:30', department: '内科', note: '定期の診察' },
];
const FEES = [
  { date: '2026-11-05', provider: 0, amount: 1200 },
  { date: '2026-11-05', provider: 1, amount: 640 },
  { date: '2026-12-03', provider: 0, amount: 1500 },
  { date: '2026-12-03', provider: 1, amount: 720 },
];

const judge = (v, low, high) => (v > high ? '高い' : v < low ? '低い' : 'なし');

// データがあれば何もしないで false、入れたら true
export function seed(dataDir) {
  const db = openDb(dataDir);
  try {
    if (hasAnyData(db)) return false;
    db.exec('BEGIN');
    try {
      const providerIds = PROVIDERS.map(
        (p) =>
          db.prepare('INSERT INTO providers (name, kind) VALUES (?, ?)').run(p.name, p.kind)
            .lastInsertRowid,
      );
      db.prepare('INSERT INTO templates (provider_id, paper_kind, fields) VALUES (?, ?, ?)').run(
        providerIds[0],
        '採血結果',
        JSON.stringify(LAB_ITEMS.map((i) => i.name)),
      );
      const visitIds = new Map();
      const visitOf = (date) => {
        if (!visitIds.has(date)) {
          visitIds.set(
            date,
            db.prepare('INSERT INTO visits (date) VALUES (?)').run(date).lastInsertRowid,
          );
        }
        return visitIds.get(date);
      };
      for (const a of APPOINTMENTS) {
        db.prepare(
          'INSERT INTO appointments (visit_id, date, time, provider_id, department, note) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(visitOf(a.date), a.date, a.time, providerIds[0], a.department, a.note);
      }
      for (const f of FEES) {
        db.prepare(
          'INSERT INTO fees (visit_id, date, provider_id, amount) VALUES (?, ?, ?, ?)',
        ).run(visitOf(f.date), f.date, providerIds[f.provider], f.amount);
      }
      const itemIds = LAB_ITEMS.map(
        (i) =>
          db
            .prepare('INSERT INTO lab_items (name, unit, description, aliases) VALUES (?, ?, ?, ?)')
            .run(i.name, i.unit, DESCRIPTIONS[i.name], JSON.stringify(i.aliases)).lastInsertRowid,
      );
      for (const lab of LABS) {
        LAB_ITEMS.forEach((item, n) => {
          const v = lab.values[n];
          db.prepare(
            'INSERT INTO lab_results (visit_id, date, lab_item_id, value, unit, low, high, judgement) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          ).run(
            visitOf(lab.date),
            lab.date,
            itemIds[n],
            String(v),
            item.unit,
            item.low,
            item.high,
            judge(v, item.low, item.high),
          );
        });
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return true;
  } finally {
    db.close();
  }
}
