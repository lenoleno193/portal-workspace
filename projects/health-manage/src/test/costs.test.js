import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { yearCosts } from '../costs.js';
import { withApp } from './helper.js';

function insert(dir) {
  const db = openDb(dir);
  db.prepare("INSERT INTO providers (name, kind) VALUES ('テスト病院', '病院')").run();
  db.prepare("INSERT INTO providers (name, kind) VALUES ('テスト薬局', '薬局')").run();
  db.prepare("INSERT INTO providers (name, kind) VALUES ('テスト歯科', '歯科')").run();
  db.prepare(
    "INSERT INTO images (file, uploaded_at, template_id, paper_date) VALUES ('p.png', '2026-12-01T00:00:00Z', NULL, '2026-12-01')",
  ).run();
  const add = db.prepare(
    'INSERT INTO fees (date, provider_id, amount, image_id) VALUES (?, ?, ?, ?)',
  );
  add.run('2026-01-01', 1, 1000, null); // 年の最初の日
  add.run('2026-12-31', 2, 200, null); // 年の最後の日
  add.run('2026-12-03', 1, 1500, 1);
  add.run('2026-12-03', 2, 700, 1);
  add.run('2026-12-10', 3, 3000, null); // 手入力（画像なし）
  add.run('2025-12-31', 1, 9999, null); // 前の年
  add.run('2027-01-01', 1, 8888, null); // 次の年
  db.close();
}

test('yearCosts：1 月〜12 月の合計が、病院と薬局の内訳の和と合う', async () => {
  await withApp({}, async ({ dataDir }) => {
    insert(dataDir);
    const db = openDb(dataDir);
    const c = yearCosts(db, 2026);
    const prev = yearCosts(db, 2025);
    db.close();
    assert.equal(c.total, 1000 + 200 + 1500 + 700 + 3000);
    assert.equal(c.hospital, 1000 + 1500 + 3000); // 歯科は病院の内訳
    assert.equal(c.pharmacy, 200 + 700);
    assert.equal(c.total, c.hospital + c.pharmacy);
    assert.equal(
      c.visits.reduce((s, v) => s + v.total, 0),
      c.total,
    );
    assert.deepEqual(
      c.visits.map((v) => v.date),
      ['2026-12-31', '2026-12-10', '2026-12-03', '2026-01-01'],
    );
    assert.equal(c.visits[2].total, 2200);
    assert.equal(prev.total, 9999);
  });
});

test('医療費の画面：合計と通院ごとの一覧、前の年への切り替え、元の画像', async () => {
  await withApp(
    { now: () => new Date(2026, 11, 21, 12, 0).getTime() },
    async ({ get, dataDir }) => {
      insert(dataDir);
      const r = await get('/costs');
      assert.equal(r.status, 200);
      assert.match(r.text, /<h1>医療費<\/h1>/);
      assert.match(r.text, /合計 6,400円/);
      assert.match(r.text, /病院 5,500円 ／ 薬局 900円/);
      assert.match(r.text, /href="\/costs\?year=2025"/);
      assert.doesNotMatch(r.text, /href="\/costs\?year=2027"/); // 来年へは進めない
      assert.match(r.text, /12\/03　合計 2,200円/);
      assert.match(r.text, /href="\/photos\/1"/);
      assert.match(r.text, /href="\/manual"/);

      const prev = await get('/costs?year=2025');
      assert.match(prev.text, /合計 9,999円/);
      assert.match(prev.text, /href="\/costs\?year=2026"/);
      // 年の指定が不正なら今年にする
      assert.match((await get('/costs?year=abc')).text, /2026 年/);
      assert.match((await get('/costs?year=1')).text, /2026 年/);
      // 料金のない年
      assert.match((await get('/costs?year=2020')).text, /合計 0円/);
    },
  );
});
