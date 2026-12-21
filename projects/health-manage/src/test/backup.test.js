import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb, TABLES, PHOTO_DIR, DB_FILE } from '../db.js';
import { seed } from '../seed.js';
import { backup, restore } from '../backup.js';

const tmp = (name) => mkdtemp(path.join(os.tmpdir(), `health-${name}-`));
const counts = (dir) => {
  const db = openDb(dir);
  const n = Object.fromEntries(
    TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c]),
  );
  db.close();
  return n;
};
const BACKUP_JS = new URL('../backup.js', import.meta.url).pathname;
const RESTORE_JS = new URL('../restore.js', import.meta.url).pathname;

test('バックアップ：コマンド 1 つで写し、写したものから元に戻せる', async () => {
  const data = await tmp('data');
  const dest = await tmp('dest');
  const back = await tmp('restored');
  try {
    seed(data);
    const before = counts(data);

    // コマンド 1 つ
    const out = execFileSync(process.execPath, [BACKUP_JS, dest], {
      env: { ...process.env, APP_DATA_DIR: data },
      encoding: 'utf8',
    });
    assert.match(out, /バックアップしました/);
    const made = (await readdir(dest)).filter((n) => n.startsWith('health-backup-'));
    assert.equal(made.length, 1);
    const folder = path.join(dest, made[0]);
    assert.deepEqual((await readdir(folder)).sort(), [PHOTO_DIR, DB_FILE].sort());

    // 写したデータベースは、そのまま開いて中身が同じ
    assert.deepEqual(counts(folder), before);
    // 元のデータを消しても、写したものは残る
    await rm(data, { recursive: true, force: true });

    // 元に戻す（空の置き場へ）
    const msg = execFileSync(process.execPath, [RESTORE_JS, folder], {
      env: { ...process.env, APP_DATA_DIR: back },
      encoding: 'utf8',
    });
    assert.match(msg, /戻しました/);
    assert.deepEqual(counts(back), before);
    const photos = await readdir(path.join(back, PHOTO_DIR));
    assert.ok(photos.length > 0);
    assert.deepEqual(
      await readFile(path.join(back, PHOTO_DIR, photos[0])),
      await readFile(path.join(folder, PHOTO_DIR, photos[0])),
    );
  } finally {
    for (const d of [data, dest, back]) await rm(d, { recursive: true, force: true });
  }
});

test('バックアップ：同じ時刻でも上書きしない。置き場の中への写しと、データのある置き場への戻しは断る', async () => {
  const data = await tmp('data');
  const dest = await tmp('dest');
  try {
    seed(data);
    const now = new Date(2026, 11, 21, 12, 0, 0);
    const a = backup(data, dest, now);
    const b = backup(data, dest, now);
    assert.notEqual(a, b);
    assert.throws(() => backup(data, path.join(data, 'backups')), /置き場の外/);
    assert.throws(() => backup(data, ''), /写し先/);
    assert.throws(() => backup(path.join(dest, 'none'), dest), /見つかりません/);
    // データのある置き場には戻さない（上書きしない）
    assert.throws(() => restore(a, data), /データがあるので/);
    assert.throws(() => restore(path.join(dest, 'none'), data), /health.db がありません/);
  } finally {
    for (const d of [data, dest]) await rm(d, { recursive: true, force: true });
  }
});
