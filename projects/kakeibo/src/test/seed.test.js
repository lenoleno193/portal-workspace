import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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
    await writeFile(path.join(other, 'kakeibo.json'), '{"items":[]}');
    assert.equal(await seed(other), false);
    assert.deepEqual(await readdir(other), ['kakeibo.json']);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
});
