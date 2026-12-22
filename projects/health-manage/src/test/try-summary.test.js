import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summaryLine, buildSummary } from '../try-summary.js';

test('採血結果：項目数と秒数が出る', () => {
  const line = summaryLine({
    file: 'a.jpg',
    ok: true,
    kind: '採血結果',
    date: '2026-01-05',
    provider: { name: 'サンプル病院' },
    items: [{}, {}, {}],
    seconds: 12,
  });
  assert.equal(
    line,
    'a.jpg | 成功 | 種類：採血結果 | 日付：2026-01-05 | 出し手：サンプル病院 | 払った額：— | 予約：— | 採血：3項目 | 薬：— | 回転：0度 | 12秒',
  );
});

test('領収書：払った額と予約の件数が出る', () => {
  const line = summaryLine({
    file: 'b.jpg',
    ok: true,
    kind: '領収書',
    date: null,
    provider: { name: 'サンプル薬局' },
    fee: 1200,
    appointments: [],
    seconds: 8,
  });
  assert.match(line, /払った額：1200円/);
  assert.match(line, /予約：0件/);
  assert.match(line, /日付：—/);
});

test('失敗：理由が出る', () => {
  const line = summaryLine({ file: 'c.jpg', ok: false, error: '時間切れです', seconds: 300 });
  assert.equal(line, 'c.jpg | 失敗 | 理由：時間切れです | 300秒');
});

test('まとめ：見出しと 1 枚 1 行', () => {
  const text = buildSummary([
    { file: 'a.jpg', ok: false, error: 'x' },
    { file: 'b.jpg', ok: false, error: 'y' },
  ]);
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], '===== まとめ =====');
});
