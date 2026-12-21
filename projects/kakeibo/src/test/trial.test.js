import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isTrial, seedIfTrial } from '../trial.js';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'kakeibo-trial-'));

test('試作の判定：APP_TRIAL が "1" のときだけ', () => {
  assert.equal(isTrial({ APP_TRIAL: '1' }), true);
  for (const v of [undefined, '0', '', 'true', '2']) {
    assert.equal(isTrial({ APP_TRIAL: v }), false, String(v));
  }
});

test('試作："1" なら入る。無い・"0" では入らない。データがあれば "1" でも入らない', async () => {
  const a = await tmp();
  const b = await tmp();
  const c = await tmp();
  try {
    assert.equal(await seedIfTrial(a, { APP_TRIAL: '1' }), true);
    assert.deepEqual(await readdir(a), ['kakeibo.json']);
    assert.equal(await seedIfTrial(b, {}), false);
    assert.equal(await seedIfTrial(b, { APP_TRIAL: '0' }), false);
    assert.deepEqual(await readdir(b), []);
    await writeFile(path.join(c, 'kakeibo.json'), '{"items":[]}');
    assert.equal(await seedIfTrial(c, { APP_TRIAL: '1' }), false);
    assert.deepEqual(await readdir(c), ['kakeibo.json']);
  } finally {
    for (const x of [a, b, c]) await rm(x, { recursive: true, force: true });
  }
});
