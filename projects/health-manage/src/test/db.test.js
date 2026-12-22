import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb, hasAnyData, TABLES, DB_FILE, PHOTO_DIR } from '../db.js';
import { seed, shouldSeed, seedIfTrial } from '../seed.js';

const withDir = async (fn) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'app-db-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const insertProvider = (db, name) =>
  db.prepare('INSERT INTO providers (name, kind) VALUES (?, ?)').run(name, '病院');

test('起動で、データベースと写真のフォルダと 9 つの表ができる。2 回目も平気', () =>
  withDir(async (dir) => {
    openDb(dir).close();
    const db = openDb(dir);
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);
    db.close();
    for (const t of TABLES) assert.ok(names.includes(t), t);
    assert.equal(TABLES.length, 9);
    assert.ok((await stat(path.join(dir, DB_FILE))).isFile());
    assert.ok((await stat(path.join(dir, PHOTO_DIR))).isDirectory());
  }));

test('表の読み書き：出し手・通院・予約・料金が入り、決まりは守られる', () =>
  withDir((dir) => {
    const db = openDb(dir);
    assert.equal(hasAnyData(db), false);
    const p = insertProvider(db, 'テスト病院');
    const v = db.prepare('INSERT INTO visits (date) VALUES (?)').run('2026-01-02');
    db.prepare('INSERT INTO appointments (visit_id, date, provider_id) VALUES (?, ?, ?)').run(
      v.lastInsertRowid,
      '2026-01-02',
      p.lastInsertRowid,
    );
    db.prepare('INSERT INTO fees (date, provider_id, amount) VALUES (?, ?, ?)').run(
      '2026-01-02',
      p.lastInsertRowid,
      1000,
    );
    assert.equal(hasAnyData(db), true);
    const row = db
      .prepare(
        'SELECT a.date, p.name, f.amount FROM appointments a JOIN providers p ON p.id = a.provider_id JOIN fees f ON f.provider_id = p.id',
      )
      .get();
    assert.deepEqual({ ...row }, { date: '2026-01-02', name: 'テスト病院', amount: 1000 });
    // 同じ日付の通院は 2 つ作れない
    assert.throws(() => db.prepare('INSERT INTO visits (date) VALUES (?)').run('2026-01-02'));
    // 存在しない出し手は指せない
    assert.throws(() =>
      db
        .prepare('INSERT INTO fees (date, provider_id, amount) VALUES (?, ?, ?)')
        .run('2026-01-02', 999, 1),
    );
    // 判定は 高い・低い・なし のどれか
    db.prepare('INSERT INTO lab_items (name) VALUES (?)').run('項目');
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO lab_results (date, lab_item_id, value, judgement) VALUES ('2026-01-02', 1, '1', '変')",
        )
        .run(),
    );
    db.close();
  }));

test('seed：サンプルが入り、2 回目は何もしない（二重に入れない）', () =>
  withDir((dir) => {
    assert.equal(seed(dir), true);
    const count = () => {
      const db = openDb(dir);
      const n = Object.fromEntries(
        TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c]),
      );
      db.close();
      return n;
    };
    const first = count();
    assert.ok(first.appointments > 0 && first.fees > 0 && first.lab_results > 0);
    assert.equal(seed(dir), false);
    assert.deepEqual(count(), first);
  }));

test('seed：すでにデータがあれば入れない', () =>
  withDir((dir) => {
    const db = openDb(dir);
    insertProvider(db, '既存');
    db.close();
    assert.equal(seed(dir), false);
    const db2 = openDb(dir);
    assert.equal(db2.prepare('SELECT COUNT(*) AS c FROM appointments').get().c, 0);
    db2.close();
  }));

test('seedIfTrial：本番の条件では入らず、試作の条件（APP_SEED_SAMPLE=1）では入る', () =>
  withDir((dir) => {
    const total = () => {
      const db = openDb(dir);
      const n = db.prepare('SELECT COUNT(*) AS c FROM providers').get().c;
      db.close();
      return n;
    };
    // 本番：何も渡されない・PORT と置き場だけ・印が 1 以外
    for (const env of [{}, { PORT: '8810', APP_DATA_DIR: dir }, { APP_SEED_SAMPLE: '0' }]) {
      assert.equal(shouldSeed(env), false);
      assert.equal(seedIfTrial(dir, env), false);
    }
    assert.equal(total(), 0);
    // 試作
    assert.equal(shouldSeed({ APP_SEED_SAMPLE: '1' }), true);
    assert.equal(seedIfTrial(dir, { APP_SEED_SAMPLE: '1' }), true);
    assert.ok(total() > 0);
    // 2 回目は二重に入れない
    assert.equal(seedIfTrial(dir, { APP_SEED_SAMPLE: '1' }), false);
  }));
