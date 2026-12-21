import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { seed } from '../seed.js';
import { sanitize, unallocated } from '../model.js';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'kakeibo-seed-'));

test('seed：空の置き場にサンプルを入れる。読み込めて、支出の子は親の額に収まる', async () => {
  const dir = await tmp();
  try {
    assert.equal(await seed(dir), true);
    const saved = JSON.parse(await readFile(path.join(dir, 'kakeibo.json'), 'utf8'));
    const items = sanitize(saved.items);
    assert.equal(items.length, saved.items.length);
    assert.ok(items.length > 5);
    for (const it of items.filter((i) => i.kind === 'expense')) {
      assert.ok(unallocated(items, it.id) >= 0, it.name);
    }
    // 作り物の 2 人（わが家・実家）。どの項目も、いずれかの人に属し、親は同じ人の中
    assert.deepEqual(
      saved.people.map((p) => p.name),
      ['わが家', '実家'],
    );
    const ids = new Set(saved.people.map((p) => p.id));
    for (const it of items) {
      assert.ok(ids.has(it.personId), it.name);
      if (it.parentId) assert.equal(items.find((x) => x.id === it.parentId).personId, it.personId);
    }
    for (const p of saved.people)
      assert.ok(
        items.some((i) => i.personId === p.id),
        p.name,
      );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('seed：データがすでにあれば何もしない（二重に入れない）', async () => {
  const dir = await tmp();
  const other = await tmp();
  try {
    await seed(dir);
    const before = await readFile(path.join(dir, 'kakeibo.json'), 'utf8');
    assert.equal(await seed(dir), false);
    assert.equal(await readFile(path.join(dir, 'kakeibo.json'), 'utf8'), before);
    await writeFile(path.join(other, 'kakeibo.json'), '{"people":[],"items":[]}');
    assert.equal(await seed(other), false);
    assert.deepEqual(await readdir(other), ['kakeibo.json']);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
});

const run = (env) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ['seed.js'], {
      cwd: path.dirname(path.dirname(fileURLToPath(import.meta.url))),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('exit', (code) => resolve({ code, out }));
  });

test('node seed.js：空の置き場に入り、データがあれば入らず、APP_DATA_DIR が無ければ失敗する', async () => {
  const dir = await tmp();
  try {
    const first = await run({ ...process.env, APP_DATA_DIR: dir });
    assert.equal(first.code, 0);
    assert.match(first.out, /入れました/);
    const before = await readFile(path.join(dir, 'kakeibo.json'), 'utf8');
    const second = await run({ ...process.env, APP_DATA_DIR: dir });
    assert.equal(second.code, 0);
    assert.match(second.out, /入れませんでした/);
    assert.equal(await readFile(path.join(dir, 'kakeibo.json'), 'utf8'), before);
    const env = { ...process.env };
    delete env.APP_DATA_DIR;
    assert.notEqual((await run(env)).code, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
