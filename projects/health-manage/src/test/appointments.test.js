import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { splitAppointments } from '../appointments.js';
import { withApp } from './helper.js';

function insert(dir) {
  const db = openDb(dir);
  db.prepare("INSERT INTO providers (name, kind) VALUES ('テスト病院', '病院')").run();
  db.prepare(
    "INSERT INTO images (file, uploaded_at, template_id, paper_date) VALUES ('p.png', '2026-12-01T00:00:00Z', NULL, '2026-12-01')",
  ).run();
  const add = db.prepare(
    'INSERT INTO appointments (date, time, provider_id, department, note, image_id) VALUES (?, ?, 1, ?, ?, ?)',
  );
  add.run('2026-06-16', '09:00', '循環器内科', '', null);
  add.run('2026-12-21', '10:00', '内科', '今日の予約', null);
  add.run('2027-09-17', '09:00', '消化器内科', '1 年先', 1);
  add.run('2027-01-10', '', '内科', '', null);
  add.run('2026-10-01', '', '内科', '前回', 1);
  db.close();
}

test('splitAppointments：これからは近い順（今日を含む）、過去は新しい順', async () => {
  await withApp({}, async ({ dataDir }) => {
    insert(dataDir);
    const db = openDb(dataDir);
    const r = splitAppointments(db, '2026-12-21');
    db.close();
    assert.deepEqual(
      r.upcoming.map((a) => a.date),
      ['2026-12-21', '2027-01-10', '2027-09-17'],
    );
    assert.deepEqual(
      r.past.map((a) => a.date),
      ['2026-10-01', '2026-06-16'],
    );
  });
});

test('予約の画面：2 つの一覧が並び、1 年先も出る。画像のある予約は押せる', async () => {
  await withApp(
    { now: () => new Date(2026, 11, 21, 12, 0).getTime() },
    async ({ get, dataDir }) => {
      insert(dataDir);
      const r = await get('/appointments');
      assert.equal(r.status, 200);
      assert.match(r.text, /<h1>予約<\/h1>/);
      const text = r.text;
      assert.ok(text.indexOf('これからの予約') < text.indexOf('過去の予約'));
      assert.ok(text.indexOf('2026/12/21 10:00') < text.indexOf('2027/09/17 09:00'));
      assert.ok(text.indexOf('2027/09/17') < text.indexOf('過去の予約'));
      assert.ok(text.indexOf('2026/10/01') < text.indexOf('2026/06/16'));
      assert.match(text, /href="\/photos\/1"/);
      assert.match(text, /href="\/manual"/);
      // 画像のない予約に、画像のリンクは付かない
      assert.equal((text.match(/href="\/photos\//g) ?? []).length, 2);
    },
  );
});

test('予約の画面：予約がなければ「ありません」', async () => {
  await withApp({}, async ({ get }) => {
    const r = await get('/appointments');
    assert.equal((r.text.match(/ありません/g) ?? []).length, 2);
  });
});
