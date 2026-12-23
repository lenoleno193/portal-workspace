// サンプルデータ（作り物）を APP_DATA_DIR のデータベースに入れる。データがすでにあれば何もしない
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { openDb, hasAnyData, PHOTO_DIR } from './db.js';

export const PROVIDERS = [
  { name: 'サンプル総合病院', kind: '病院' },
  { name: 'サンプル薬局', kind: '薬局' },
  { name: 'サンプル歯科', kind: '歯科' },
];

export const LAB_ITEMS = [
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
export const LABS = [
  { date: '2026-11-05', values: [212, 145, 12.1] },
  { date: '2026-12-03', values: [205, 142, 12.5] },
];

// 紙の日付ごとの画像（作り物の 1×1 の画像）。病院の予約票・採血結果、薬局の領収書
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);
const DATES = ['2026-11-05', '2026-12-03'];

// 予約票の予約（病院）。紙の日付ごとに 1 件と、これからの予約
const APPOINTMENTS = [
  { date: '2026-11-05', time: '10:30', department: '内科', note: '定期の診察', paper: 0 },
  { date: '2026-12-03', time: '09:00', department: '内科', note: '採血の結果説明', paper: 1 },
  { date: '2027-01-14', time: '10:30', department: '内科', note: '定期の診察', paper: 1 },
];
// 料金：provider は PROVIDERS の番号。paper が無いものは手入力（画像なし）
const FEES = [
  { date: '2026-11-05', provider: 0, amount: 1200, paper: 0 },
  { date: '2026-11-05', provider: 1, amount: 640, paper: 0 },
  { date: '2026-12-03', provider: 0, amount: 1500, paper: 1 },
  { date: '2026-12-03', provider: 1, amount: 720, paper: 1 },
];
// 手入力（歯科など）：写真なし
const MANUAL_APPOINTMENTS = [
  { date: '2026-12-10', time: '15:00', provider: 2, department: '歯科', note: '歯石の除去' },
];
const MANUAL_FEES = [{ date: '2026-12-10', provider: 2, amount: 3000 }];

// 注意事項（作り物。長い文の見え方も確かめられるよう、1 つは長めにしてある）
const CAUTION_A =
  'めまい・ふらつきが出ることがあります。高いところでの作業や車の運転は注意してください。自己判断でやめず、気になる症状があれば医師か薬剤師に相談してください。';
const CAUTION_B = '筋肉の痛み、だるさ、尿の色の変化があるときは、すぐに受診してください。';

// 薬ごとの要約（作り物。全文 effect・caution を短くまとめたもの）
export const MEDICINE_SUMMARIES = {
  'サンプル錠 5mg': {
    effect_summary: '血圧を下げる薬',
    caution_summary: 'めまい・ふらつきに注意。気になる症状は医師か薬剤師に相談する。',
  },
  テスト配合錠: {
    effect_summary: 'コレステロールを下げる薬',
    caution_summary: '筋肉の痛みやだるさ、尿の色の変化があればすぐ受診する。',
  },
  ダミー整腸薬: {
    effect_summary: 'おなかの調子を整える薬',
    caution_summary: '抗生物質と一緒に飲むときは医師か薬剤師の指示に従う。',
  },
};

// お薬リスト（薬局）。紙の日付ごとに、薬と処方元（作り物）
export const MEDICINE_LISTS = [
  {
    date: '2026-11-05',
    prescriber: 'サンプル総合病院 内科',
    medicines: [
      {
        name: 'サンプル錠 5mg',
        dose: '1 錠',
        usage: '1 日 1 回 朝食後',
        days: '28 日分',
        effect: '血圧を下げる薬です',
        caution: CAUTION_A,
      },
      {
        name: 'テスト配合錠',
        dose: '1 錠',
        usage: '1 日 1 回 夕食後',
        days: '28 日分',
        effect: 'コレステロールを下げる薬です',
        caution: CAUTION_B,
      },
    ],
  },
  {
    date: '2026-12-03',
    prescriber: 'サンプル総合病院 内科',
    medicines: [
      {
        name: 'サンプル錠 5mg',
        dose: '1 錠',
        usage: '1 日 1 回 朝食後',
        days: '28 日分',
        effect: '血圧を下げる薬です',
        caution: CAUTION_A,
      },
      {
        name: 'テスト配合錠',
        dose: '1 錠',
        usage: '1 日 1 回 夕食後',
        days: '28 日分',
        effect: 'コレステロールを下げる薬です',
        caution: CAUTION_B,
      },
      {
        name: 'ダミー整腸薬',
        dose: '1 包',
        usage: '1 日 3 回 毎食後',
        days: '14 日分',
        effect: 'おなかの調子を整える薬です',
        caution: '抗生物質と一緒に飲むときは、医師か薬剤師の指示に従ってください。',
      },
    ],
  },
];

const judge = (v, low, high) => (v > high ? '高い' : v < low ? '低い' : 'なし');

// サンプルを入れてよいのは試作のときだけ。ポータルが試作に渡す確かな印は今のところ無いので、
// 既定では入れない。試作の起動で APP_SEED_SAMPLE=1 が渡されたときだけ入れる（本番は渡さない）
export function shouldSeed(env = process.env) {
  return env.APP_SEED_SAMPLE === '1';
}

// 起動時に呼ぶ。試作の印があるときだけ seed する。入れたら true
export function seedIfTrial(dataDir, env = process.env) {
  return shouldSeed(env) ? seed(dataDir) : false;
}

// データがあれば何もしないで false、入れたら true
export function seed(dataDir) {
  const db = openDb(dataDir);
  try {
    if (hasAnyData(db)) return false;
    db.exec('BEGIN');
    try {
      const run = (sql, ...args) => Number(db.prepare(sql).run(...args).lastInsertRowid);
      const providerIds = PROVIDERS.map((p) =>
        run('INSERT INTO providers (name, kind) VALUES (?, ?)', p.name, p.kind),
      );
      const itemIds = LAB_ITEMS.map((i) =>
        run(
          'INSERT INTO lab_items (name, unit, description, aliases) VALUES (?, ?, ?, ?)',
          i.name,
          i.unit,
          DESCRIPTIONS[i.name],
          JSON.stringify(i.aliases),
        ),
      );
      const addTemplate = (provider, paperKind, fields) =>
        run(
          'INSERT INTO templates (provider_id, paper_kind, fields) VALUES (?, ?, ?)',
          providerIds[provider],
          paperKind,
          JSON.stringify(fields),
        );
      const apptTemplate = addTemplate(0, '予約票', [
        { name: '予約日', column: 'appointment_date' },
        { name: '診療科', column: 'department' },
        { name: '内容', column: 'note' },
        { name: '料金', column: 'fee' },
      ]);
      const labTemplate = addTemplate(
        0,
        '採血結果',
        LAB_ITEMS.map((i, n) => ({ name: i.name, column: 'lab_item', labItemId: itemIds[n] })),
      );
      const receiptTemplate = addTemplate(1, '領収書', [{ name: '料金', column: 'fee' }]);

      const medicineTemplate = addTemplate(1, 'お薬リスト', [{ name: '薬', column: 'medicine' }]);

      const visitIds = new Map();
      const visitOf = (date) => {
        if (!visitIds.has(date)) {
          visitIds.set(date, run('INSERT INTO visits (date) VALUES (?)', date));
        }
        return visitIds.get(date);
      };
      // 画像：[紙の日付の番号] ごとに、予約票・採血結果・領収書
      const addImage = (name, template, date) => {
        const file = `sample-${name}.png`;
        writeFileSync(path.join(dataDir, PHOTO_DIR, file), PNG);
        return run(
          'INSERT INTO images (file, uploaded_at, template_id, paper_date, rotate) VALUES (?, ?, ?, ?, ?)',
          file,
          `${date}T12:00:00.000Z`,
          template,
          date,
          name === 'lab-0' ? 90 : 0,
        );
      };
      const apptImages = DATES.map((d, n) => addImage(`appt-${n}`, apptTemplate, d));
      const labImages = DATES.map((d, n) => addImage(`lab-${n}`, labTemplate, d));
      const receiptImages = DATES.map((d, n) => addImage(`receipt-${n}`, receiptTemplate, d));

      MEDICINE_LISTS.forEach((list, n) => {
        const imageId = addImage(`medicine-${n}`, medicineTemplate, list.date);
        for (const m of list.medicines) {
          run(
            'INSERT INTO medicines (visit_id, date, provider_id, prescriber, name, dose, usage, days, effect, caution, effect_summary, caution_summary, image_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            visitOf(list.date),
            list.date,
            providerIds[1],
            list.prescriber,
            m.name,
            m.dose,
            m.usage,
            m.days,
            m.effect,
            m.caution,
            MEDICINE_SUMMARIES[m.name].effect_summary,
            MEDICINE_SUMMARIES[m.name].caution_summary,
            imageId,
          );
        }
      });

      for (const a of APPOINTMENTS) {
        run(
          'INSERT INTO appointments (visit_id, date, time, provider_id, department, note, image_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
          visitOf(a.date),
          a.date,
          a.time,
          providerIds[0],
          a.department,
          a.note,
          apptImages[a.paper],
        );
      }
      for (const a of MANUAL_APPOINTMENTS) {
        run(
          'INSERT INTO appointments (visit_id, date, time, provider_id, department, note) VALUES (?, ?, ?, ?, ?, ?)',
          visitOf(a.date),
          a.date,
          a.time,
          providerIds[a.provider],
          a.department,
          a.note,
        );
      }
      for (const f of FEES) {
        run(
          'INSERT INTO fees (visit_id, date, provider_id, amount, image_id) VALUES (?, ?, ?, ?, ?)',
          visitOf(f.date),
          f.date,
          providerIds[f.provider],
          f.amount,
          (f.provider === 0 ? apptImages : receiptImages)[f.paper],
        );
      }
      for (const f of MANUAL_FEES) {
        run(
          'INSERT INTO fees (visit_id, date, provider_id, amount) VALUES (?, ?, ?, ?)',
          visitOf(f.date),
          f.date,
          providerIds[f.provider],
          f.amount,
        );
      }
      LABS.forEach((lab, paper) => {
        LAB_ITEMS.forEach((item, n) => {
          const v = lab.values[n];
          run(
            'INSERT INTO lab_results (visit_id, date, lab_item_id, value, unit, low, high, judgement, image_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            visitOf(lab.date),
            lab.date,
            itemIds[n],
            String(v),
            item.unit,
            item.low,
            item.high,
            judge(v, item.low, item.high),
            labImages[paper],
          );
        });
      });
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
