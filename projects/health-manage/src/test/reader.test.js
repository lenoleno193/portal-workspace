import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  toIsoDate,
  normalizeResult,
  extractJson,
  buildArgs,
  parseOutput,
  readImage,
} from '../reader.js';
import { seed, SAMPLE } from '../seed.js';

test('toIsoDate：和暦を西暦に直す。不正な日付は null', () => {
  assert.equal(toIsoDate('令和8年12月3日'), '2026-12-03');
  assert.equal(toIsoDate('令和元年5月1日'), '2019-05-01');
  assert.equal(toIsoDate('R8.1.5'), '2026-01-05');
  assert.equal(toIsoDate('平成31年4月30日'), '2019-04-30');
  assert.equal(toIsoDate('2026/2/3'), '2026-02-03');
  assert.equal(toIsoDate('2026-02-30'), null);
  assert.equal(toIsoDate('あいう'), null);
  assert.equal(toIsoDate(undefined), null);
});

test('normalizeResult：予約票は予約と料金、採血結果は項目と判定', () => {
  const a = normalizeResult({
    kind: '予約票',
    date: '令和8年12月3日',
    appointments: [{ datetime: '令和9年1月14日 10:30', department: '内科', note: '診察' }],
    fee: '1,500',
  });
  assert.deepEqual(a, {
    ok: true,
    kind: '予約票',
    date: '2026-12-03',
    appointments: [{ date: '2027-01-14', time: '10:30', department: '内科', note: '診察' }],
    fee: 1500,
  });
  const b = normalizeResult({
    kind: '採血結果',
    date: '2026-12-03',
    items: [
      { name: 'A', value: 150, unit: 'mg/dL', low: '60', high: 139, judgement: 'H' },
      { name: 'B', value: '1.0', unit: '', low: null, high: null, judgement: '' },
    ],
  });
  assert.equal(b.items[0].judgement, '高い');
  assert.equal(b.items[0].value, '150');
  assert.equal(b.items[0].low, 60);
  assert.equal(b.items[1].judgement, 'なし');
  assert.equal(b.items[1].low, null);
});

test('normalizeResult：種類・日付が無ければ失敗', () => {
  assert.equal(normalizeResult({ kind: '謎', date: '2026-01-01' }).ok, false);
  assert.equal(normalizeResult({ kind: '予約票', date: '' }).ok, false);
  assert.equal(normalizeResult(null).ok, false);
});

test('extractJson：囲みや前置きがあっても拾う。壊れていれば null', () => {
  assert.deepEqual(extractJson('結果です\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('{"a":{"b":2}}'), { a: { b: 2 } });
  assert.equal(extractJson('なし'), null);
  assert.equal(extractJson('{壊れ}'), null);
});

test('buildArgs：非対話・JSON 出力・その画像だけ読める許可', () => {
  const args = buildArgs({ imagePath: '/data/x.jpg' });
  assert.equal(args[0], '-p');
  assert.ok(args.includes('json'));
  assert.ok(args[1].includes('/data/x.jpg'));
  assert.equal(args.at(-1), 'Read(//data/x.jpg)');
});

test('parseOutput：成功・失敗を見分ける', () => {
  const ok = parseOutput({ code: 0, stdout: JSON.stringify({ result: 'x' }), stderr: '' });
  assert.deepEqual(ok, { ok: true, text: 'x' });
  assert.equal(parseOutput({ code: 1, stdout: '', stderr: 'boom' }).ok, false);
  assert.equal(parseOutput({ code: 0, stdout: '{"is_error":true}', stderr: '' }).ok, false);
});

test('readImage：偽の claude で、整えた結果と QR・時間を返す', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reader-'));
  try {
    const fake = path.join(root, 'fake-claude.sh');
    const reply = JSON.stringify({
      kind: '処方箋',
      date: '令和8年12月1日',
      medicines: ['サンプル薬'],
      qr: { found: false },
    });
    await writeFile(fake, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify({ result: reply })}\nEOF\n`, {
      mode: 0o700,
    });
    const r = await readImage('/tmp/none.jpg', { claudeBin: fake });
    assert.equal(r.ok, true);
    assert.equal(r.date, '2026-12-01');
    assert.deepEqual(r.medicines, ['サンプル薬']);
    assert.deepEqual(r.qr, { found: false, text: '' });
    assert.equal(typeof r.seconds, 'number');
    const bad = await readImage('/tmp/none.jpg', { claudeBin: path.join(root, 'nothing') });
    assert.equal(bad.ok, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('seed：空の置き場に入れ、2 回目は何もしない。既存データも壊さない', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'seed-'));
  try {
    const dir = path.join(root, 'data');
    assert.equal(await seed(dir), true);
    const saved = JSON.parse(await readFile(path.join(dir, 'records.json'), 'utf8'));
    assert.deepEqual(saved, SAMPLE);
    await writeFile(path.join(dir, 'records.json'), '{"mine":1}');
    assert.equal(await seed(dir), false);
    assert.equal(await readFile(path.join(dir, 'records.json'), 'utf8'), '{"mine":1}');
    const other = path.join(root, 'other');
    await seed(other);
    await rm(path.join(other, 'records.json'));
    await writeFile(path.join(other, 'x.txt'), 'a');
    assert.equal(await seed(other), false);
    assert.deepEqual(await readdir(other), ['x.txt']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
