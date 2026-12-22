import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, readdir, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb, TABLES, PHOTO_DIR } from '../db.js';
import { seed } from '../seed.js';
import { run } from '../reset.js';
import { PENDING_DIR } from '../pending.js';
import { restore } from '../backup.js';

const tmp = (name) => mkdtemp(path.join(os.tmpdir(), `health-${name}-`));
const CMD = new URL('../reset.js', import.meta.url).pathname;
const counts = (dir) => {
  const db = openDb(dir);
  const n = Object.fromEntries(
    TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c]),
  );
  db.close();
  return n;
};
const withPending = async (dir) => {
  await mkdir(path.join(dir, PENDING_DIR), { recursive: true });
  await writeFile(path.join(dir, PENDING_DIR, 'a.json'), '{}');
  await writeFile(path.join(dir, PENDING_DIR, 'a.png'), 'x');
};

test('一覧だけ：--yes がなければ何も変えない', async () => {
  const data = await tmp('data');
  try {
    seed(data);
    await withPending(data);
    const before = counts(data);
    const photos = (await readdir(path.join(data, PHOTO_DIR))).length;
    const out = execFileSync(process.execPath, [CMD], {
      env: { ...process.env, APP_DATA_DIR: data },
      encoding: 'utf8',
    });
    assert.match(out, /消す予定/);
    assert.deepEqual(counts(data), before);
    assert.equal((await readdir(path.join(data, PHOTO_DIR))).length, photos);
    assert.equal((await readdir(path.join(data, PENDING_DIR))).length, 2);
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});

test('--yes で空になり、写しから元に戻せる', async () => {
  const data = await tmp('data');
  const dest = await tmp('dest');
  const back = await tmp('restored');
  try {
    seed(data);
    await withPending(data);
    const before = counts(data);
    const photos = (await readdir(path.join(data, PHOTO_DIR))).length;
    assert.ok(photos > 0);

    const out = run(data, { yes: true, backupTo: dest }).join('\n');
    assert.match(out, /写しを取りました/);
    for (const n of Object.values(counts(data))) assert.equal(n, 0);
    assert.equal((await readdir(path.join(data, PHOTO_DIR))).length, 0);
    assert.equal((await readdir(path.join(data, PENDING_DIR))).length, 0);

    const [made] = await readdir(dest);
    assert.equal(restore(path.join(dest, made), back), photos);
    assert.deepEqual(counts(back), before);
  } finally {
    for (const d of [data, dest, back]) await rm(d, { recursive: true, force: true });
  }
});

test('写しが取れないときは消さない', async () => {
  const data = await tmp('data');
  try {
    seed(data);
    const before = counts(data);
    assert.throws(() => run(data, { yes: true, backupTo: path.join(data, 'x') }), /置き場の外/);
    assert.deepEqual(counts(data), before);
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});

test('アプリがデータベースを開いたままでも初期化できる', async () => {
  const data = await tmp('data');
  const dest = await tmp('dest');
  try {
    seed(data);
    const open = openDb(data); // 動いているアプリのつもり
    run(data, { yes: true, backupTo: dest });
    assert.equal(open.prepare('SELECT COUNT(*) AS c FROM providers').get().c, 0);
    open.close();
  } finally {
    await rm(data, { recursive: true, force: true });
    await rm(dest, { recursive: true, force: true });
  }
});
