import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../db.js';
import { seed } from '../seed.js';
import { saveAppointment, getOrCreateVisit, deleteAppointment } from '../store.js';
import { run } from '../dedupe-appointments.js';
import { withApp } from './helper.js';

const NOW = { now: () => new Date(2026, 11, 21, 12, 0).getTime() };
const CMD = new URL('../dedupe-appointments.js', import.meta.url).pathname;

const appt = (db, over = {}) => {
  const date = over.date ?? '2027-09-17';
  return saveAppointment(db, {
    visitId: getOrCreateVisit(db, date),
    date,
    time: '09:00',
    providerId: 1,
    department: '消化器内科',
    note: '',
    ...over,
  });
};
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;

function prepare(dir) {
  const db = openDb(dir);
  db.prepare("INSERT INTO providers (name, kind) VALUES ('テスト病院', '病院')").run();
  return db;
}

test('同じ予約は足さず、メモが違えば新しいほうで上書きする', async () => {
  await withApp(NOW, async ({ dataDir }) => {
    const db = prepare(dataDir);
    assert.equal(appt(db, { note: '前のメモ' }), 'added');
    assert.equal(appt(db, { note: '新しいメモ' }), 'duplicate');
    assert.equal(count(db, 'appointments'), 1);
    assert.equal(db.prepare('SELECT note FROM appointments').get().note, '新しいメモ');
    // 診療科・時刻が違えば別の予約
    assert.equal(appt(db, { department: '内科' }), 'added');
    assert.equal(appt(db, { time: '10:00' }), 'added');
    assert.equal(count(db, 'appointments'), 3);
    db.close();
  });
});

test('手入力：同じ予約を 2 回入れても 1 件。件数が出る', async () => {
  await withApp(NOW, async ({ postForm, get, dataDir }) => {
    prepare(dataDir).close();
    const form = {
      date: '2027-02-10',
      time: '15:00',
      department: '歯科',
      note: 'a',
      provider: '1',
    };
    assert.equal((await postForm('/manual/appointment', form)).location, '/appointments?added=1');
    const again = await postForm('/manual/appointment', { ...form, note: 'b' });
    assert.equal(again.location, '/appointments?dup=1');
    const page = await get(again.location);
    assert.match(page.text, /新しく足した 0 件、すでにあったので足さなかった 1 件/);
    const db = openDb(dataDir);
    assert.equal(count(db, 'appointments'), 1);
    assert.equal(db.prepare('SELECT note FROM appointments').get().note, 'b');
    db.close();
  });
});

test('削除：確認の画面を出し、押すと予約だけ消える。空になった通院も消える', async () => {
  await withApp(NOW, async ({ get, postForm, dataDir, request }) => {
    const db = prepare(dataDir);
    db.prepare(
      "INSERT INTO images (file, uploaded_at, template_id, paper_date) VALUES ('p.png', '2026-12-01T00:00:00Z', NULL, '2026-12-01')",
    ).run();
    appt(db, { imageId: 1 }); // 通院 1：予約だけ
    appt(db, { date: '2027-10-01' }); // 通院 2：予約と料金
    db.prepare('INSERT INTO fees (visit_id, date, provider_id, amount) VALUES (2, ?, 1, 500)').run(
      '2027-10-01',
    );
    db.close();

    const list = await get('/appointments');
    assert.match(list.text, /href="\/appointments\/1\/delete"/);
    assert.match(list.text, />削除</);
    const confirm = await get('/appointments/1/delete');
    assert.match(confirm.text, /よろしいですか/);
    assert.match(confirm.text, /action="\/appointments\/1\/delete"/);
    assert.equal((await get('/appointments/99/delete')).status, 404);

    // Origin なしは断る
    assert.equal((await request('POST', '/appointments/1/delete', { origin: false })).status, 403);
    const r = await postForm('/appointments/1/delete');
    assert.equal(r.location, '/appointments?deleted=1');
    assert.match((await get(r.location)).text, /削除しました/);
    assert.equal((await postForm('/appointments/1/delete')).status, 404);

    const after = openDb(dataDir);
    assert.equal(count(after, 'appointments'), 1);
    assert.equal(count(after, 'images'), 1); // 元の画像は残る
    assert.equal(count(after, 'visits'), 2 - 1); // 空になった通院 1 だけ消える
    // 料金が残っている通院は、予約を消しても残る
    assert.equal(deleteAppointment(after, 2), true);
    assert.equal(count(after, 'fees'), 1);
    assert.equal(count(after, 'visits'), 1);
    after.close();
  });
});

test('片付けのコマンド：既定は件数だけ。--yes で写しを取ってから 1 件にまとめる', async () => {
  const data = await mkdtemp(path.join(os.tmpdir(), 'health-dedupe-'));
  const backups = await mkdtemp(path.join(os.tmpdir(), 'health-dedupe-bk-'));
  seed(data);
  const db = openDb(data);
  const before = count(db, 'appointments');
  const insert = db.prepare(
    "INSERT INTO appointments (visit_id, date, time, provider_id, department, note) VALUES (NULL, '2027-01-14', '10:30', 1, '内科', ?)",
  );
  insert.run('重複 1');
  insert.run('重複 2');
  db.close();

  const dry = run(data);
  assert.match(dry[0], /1 組、まとめると 2 件減ります/);
  const check = openDb(data);
  assert.equal(count(check, 'appointments'), before + 2);
  check.close();

  const out = execFileSync(process.execPath, [CMD, '--yes', '--backup-to', backups], {
    env: { ...process.env, APP_DATA_DIR: data },
    encoding: 'utf8',
  });
  assert.match(out, /2 件をまとめました/);
  assert.match(out, /写しを取りました/);
  const done = openDb(data);
  assert.equal(count(done, 'appointments'), before);
  assert.equal(
    done.prepare("SELECT note FROM appointments WHERE date = '2027-01-14'").get().note,
    '重複 2',
  );
  done.close();
  // 重複がなければ何もしない
  assert.match(run(data, { yes: true, backupTo: backups })[0], /0 組、0 件/);
});
