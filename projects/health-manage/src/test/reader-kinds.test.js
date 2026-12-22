import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeResult, buildArgs, KINDS } from '../reader.js';

test('normalizeResult：お薬リストは種類を持ち、種類・日付・出し手だけ読む', () => {
  assert.ok(KINDS.includes('お薬リスト'));
  const r = normalizeResult({
    kind: 'お薬リスト',
    date: '2026-12-03',
    provider: { name: 'テスト薬局', kind: '薬局' },
  });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'お薬リスト');
  assert.equal(r.date, '2026-12-03');
  assert.equal(r.provider.name, 'テスト薬局');
});

test('normalizeResult：採血で値が「—」だけの項目は残さない', () => {
  const b = normalizeResult({
    kind: '採血結果',
    items: [
      { name: 'A', value: '—' },
      { name: 'B', value: ' ― ' },
      { name: 'C', value: '5', unit: 'U' },
    ],
  });
  assert.deepEqual(
    b.items.map((i) => i.name),
    ['C'],
  );
});

test('buildArgs：払った額を取り、向きは自分で補う指示が入っている', () => {
  const args = buildArgs({ imagePath: '/data/x.jpg' });
  const sys = args[args.indexOf('--append-system-prompt') + 1];
  assert.ok(sys.includes('払った額'));
  assert.ok(sys.includes('さかさま'));
  assert.ok(sys.includes('お薬リスト'));
});
