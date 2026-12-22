import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb, TABLES, PHOTO_DIR } from '../db.js';
import { seed } from '../seed.js';
import { run } from '../remove-sample.js';

const tmp = (name) => mkdtemp(path.join(os.tmpdir(), `health-${name}-`));
const CMD = new URL('../remove-sample.js', import.meta.url).pathname;
const counts = (dir) => {
  const db = openDb(dir);
  const n = Object.fromEntries(
    TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c]),
  );
  db.close();
  return n;
};

// 作り物を入れてから、作り物ではない記録（本物のつもり）を足す
function mixed(dir) {
  seed(dir);
  const db = openDb(dir);
  const one = (sql, ...a) => Number(db.prepare(sql).run(...a).lastInsertRowid);
  const prov = one("INSERT INTO providers (name, kind) VALUES ('テスト内科', '病院')");
  const visit = one("INSERT INTO visits (date) VALUES ('2026-10-01')");
  one(
    'INSERT INTO appointments (visit_id, date, provider_id) VALUES (?, ?, ?)',
    visit,
    '2026-10-01',
    prov,
  );
  // 作り物と同じ日の通院に、本物の料金を足す
  const shared = db.prepare("SELECT id FROM visits WHERE date = '2026-11-05'").get().id;
  one(
    'INSERT INTO fees (visit_id, date, provider_id, amount) VALUES (?, ?, ?, ?)',
    shared,
    '2026-11-05',
    prov,
    500,
  );
  // 本物の検査項目と、それを使う採血結果。作り物の項目を使う本物の結果
  const real = one("INSERT INTO lab_items (name, unit) VALUES ('テスト項目', 'U')");
  one(
    "INSERT INTO lab_results (visit_id, date, lab_item_id, value) VALUES (?, '2026-10-01', ?, '1')",
    visit,
    real,
  );
  const hb = db.prepare("SELECT id FROM lab_items WHERE name = 'ヘモグロビン'").get().id;
  one(
    "INSERT INTO lab_results (visit_id, date, lab_item_id, value) VALUES (?, '2026-10-01', ?, '13.3')",
    visit,
    hb,
  );
  db.close();
}

test('一覧だけ：--yes がなければ何も変えない', async () => {
  const data = await tmp('data');
  try {
    mixed(data);
    const before = counts(data);
    const out = execFileSync(process.execPath, [CMD], {
      env: { ...process.env, APP_DATA_DIR: data },
      encoding: 'utf8',
    });
    assert.match(out, /消す予定/);
    assert.deepEqual(counts(data), before);
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});

test('--yes：作り物だけが消え、本物と写真のファイルは残る。写しも取れる', async () => {
  const data = await tmp('data');
  const dest = await tmp('dest');
  try {
    mixed(data);
    const photos = (await readdir(path.join(data, PHOTO_DIR))).length;
    const out = run(data, { yes: true, backupTo: dest }).join('\n');
    assert.match(out, /写しを取りました/);
    assert.equal((await readdir(dest)).length, 1);
    assert.equal((await readdir(path.join(data, PHOTO_DIR))).length, photos);

    const db = openDb(data);
    const col = (sql) =>
      db
        .prepare(sql)
        .all()
        .map((r) => Object.values(r)[0]);
    const count = (t) => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
    assert.deepEqual(col('SELECT name FROM providers'), ['テスト内科']);
    assert.equal(count('templates'), 0);
    assert.equal(count('images'), 0);
    assert.equal(count('appointments'), 1);
    assert.deepEqual(col('SELECT amount FROM fees'), [500]);
    // 本物の結果は 2 件だけ残り、作り物の結果は消えた
    assert.deepEqual(col('SELECT value FROM lab_results ORDER BY id'), ['1', '13.3']);
    // 本物が使っている項目は残り、使われていない作り物の項目は消えた
    assert.deepEqual(col('SELECT name FROM lab_items ORDER BY id'), ['ヘモグロビン', 'テスト項目']);
    // 空になった通院は消え、本物がつながる通院は残る
    assert.deepEqual(col('SELECT date FROM visits ORDER BY date'), ['2026-10-01', '2026-11-05']);
    db.close();
  } finally {
    await rm(data, { recursive: true, force: true });
    await rm(dest, { recursive: true, force: true });
  }
});

test('写しが取れないときは消さない', async () => {
  const data = await tmp('data');
  try {
    mixed(data);
    const before = counts(data);
    // 写し先が置き場の中だと、バックアップは断る
    assert.throws(() => run(data, { yes: true, backupTo: path.join(data, 'x') }), /置き場の外/);
    assert.deepEqual(counts(data), before);
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});
