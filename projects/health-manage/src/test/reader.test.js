import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  toIsoDate,
  normalizeResult,
  extractJson,
  buildArgs,
  parseOutput,
  readImage,
  parseDescriptions,
  buildDescribeArgs,
  normalizeRotate,
} from '../reader.js';

test('回転の角度：0・90・180・270 だけ受け取り、読み取り結果と指示文に入る', () => {
  assert.equal(normalizeRotate('180'), 180);
  assert.equal(normalizeRotate(270), 270);
  assert.equal(normalizeRotate(45), 0);
  assert.equal(normalizeRotate(undefined), 0);
  const raw = { kind: '採血結果', provider: { name: 'テスト病院' }, rotate: 180 };
  assert.equal(normalizeResult(raw).rotate, 180);
  assert.equal(normalizeResult({ ...raw, rotate: 'x' }).rotate, 0);
  assert.match(buildArgs({ imagePath: '/tmp/a.png' }).join(' '), /"rotate":0 か 90/);
});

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
    provider: { name: 'テスト病院', kind: '病院' },
    appointments: [{ datetime: '令和9年1月14日 10:30', department: '内科', note: '診察' }],
    fee: '1,500',
  });
  assert.deepEqual(a, {
    ok: true,
    kind: '予約票',
    date: '2026-12-03',
    provider: { name: 'テスト病院', kind: '病院' },
    rotate: 0,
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

test('normalizeResult：種類が無ければ失敗。日付が読めないときは null で返す（手入力する）', () => {
  assert.equal(normalizeResult({ kind: '謎', date: '2026-01-01' }).ok, false);
  assert.equal(normalizeResult(null).ok, false);
  const r = normalizeResult({ kind: '予約票', date: '' });
  assert.equal(r.ok, true);
  assert.equal(r.date, null);
  assert.deepEqual(r.provider, { name: '', kind: '病院' });
});

test('normalizeResult：領収書は料金だけ', () => {
  const r = normalizeResult({
    kind: '領収書',
    date: '2026-12-03',
    provider: { name: 'テスト薬局', kind: '薬局' },
    fee: '640',
  });
  assert.equal(r.fee, 640);
  assert.deepEqual(r.appointments, []);
});

test('parseDescriptions・buildDescribeArgs：聞いた項目だけ、文字列だけを残す', () => {
  const d = parseDescriptions('{"A":" 目安 ","B":3,"X":"余計"}', ['A', 'B', 'C']);
  assert.deepEqual(d, { A: '目安', B: '', C: '' });
  assert.deepEqual(parseDescriptions('壊れ', ['A']), { A: '' });
  const args = buildDescribeArgs({ names: ['A'] });
  assert.equal(args[0], '-p');
  assert.ok(args[1].includes('["A"]'));
  assert.ok(!args.includes('--allowedTools'));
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
