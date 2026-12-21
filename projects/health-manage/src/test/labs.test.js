import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { labSummaries, labDetail, lineChartSvg } from '../labs.js';
import { withApp } from './helper.js';

function insert(dir) {
  const db = openDb(dir);
  db.prepare(
    "INSERT INTO lab_items (name, unit, description) VALUES ('テスト項目', 'U/L', '血液中の目安。高いほど大きい')",
  ).run();
  db.prepare("INSERT INTO lab_items (name, unit) VALUES ('結果のない項目', '')").run();
  db.prepare("INSERT INTO lab_items (name, unit) VALUES ('判定なしの項目', 'mg')").run();
  const add = db.prepare(
    'INSERT INTO lab_results (date, lab_item_id, value, unit, low, high, judgement) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  add.run('2026-10-01', 1, '30', 'U/L', 10, 40, 'なし');
  add.run('2026-11-05', 1, '45', 'U/L', 10, 40, '高い');
  add.run('2026-12-03', 1, '8', 'U/L', 10, 40, '低い');
  // 値が基準値を超えていても、紙に H・L の印がなければ「なし」のまま（臨床判断値は使わない）
  add.run('2026-12-03', 3, '999', 'mg', 1, 5, 'なし');
  db.close();
}

test('labSummaries・labDetail：最新の値と、移り変わり。結果のない項目は出さない', async () => {
  await withApp({}, async ({ dataDir }) => {
    insert(dataDir);
    const db = openDb(dataDir);
    const list = labSummaries(db);
    assert.deepEqual(
      list.map((i) => [i.name, i.latest.value, i.latest.judgement]),
      [
        ['テスト項目', '8', '低い'],
        ['判定なしの項目', '999', 'なし'],
      ],
    );
    const d = labDetail(db, 1);
    assert.deepEqual(
      d.results.map((r) => r.date),
      ['2026-10-01', '2026-11-05', '2026-12-03'],
    );
    assert.equal(labDetail(db, 99), null);
    db.close();
  });
});

test('lineChartSvg：基準値の帯と、折れ線、外れた回の印', () => {
  const svg = lineChartSvg(
    [
      { date: '2026-10-01', value: '30', low: 10, high: 40, judgement: 'なし' },
      { date: '2026-11-05', value: '45', low: 10, high: 40, judgement: '高い' },
    ],
    'テスト項目',
  );
  assert.match(svg, /<svg /);
  assert.match(svg, /基準値の範囲/);
  assert.match(svg, /<polyline /);
  assert.equal((svg.match(/<circle /g) ?? []).length, 2);
  assert.match(svg, />高</);
  // 数値でない値だけなら、グラフにしない
  assert.match(
    lineChartSvg([{ date: '2026-10-01', value: '陽性', judgement: 'なし' }], 'x'),
    /グラフにできる数値がありません/,
  );
  // 1 回だけでも描ける
  assert.match(
    lineChartSvg(
      [{ date: '2026-10-01', value: '5', low: null, high: null, judgement: 'なし' }],
      'x',
    ),
    /<circle /,
  );
});

test('採血の画面：一覧に最新の値と「高い・低い」、押すとグラフ・表・意味の説明', async () => {
  await withApp({}, async ({ get, dataDir }) => {
    insert(dataDir);
    const r = await get('/labs');
    assert.equal(r.status, 200);
    assert.match(r.text, /<h1>採血<\/h1>/);
    assert.match(r.text, /テスト項目<\/strong>　8 U\/L <span class="badge">低い<\/span>/);
    assert.doesNotMatch(r.text, /結果のない項目/);
    assert.match(r.text, /href="\/labs\/1"/);
    // 基準値を超えていても、紙の印がなければ印は付かない
    assert.match(r.text, /999 mg \s*<br>/);

    const d = await get('/labs/1');
    assert.equal(d.status, 200);
    assert.match(d.text, /<h1>テスト項目<\/h1>/);
    assert.match(d.text, /<polyline /);
    assert.match(d.text, /基準値の範囲/);
    assert.match(d.text, /2026\/11\/05/);
    assert.match(d.text, /10〜40/);
    assert.match(d.text, /血液中の目安。高いほど大きい/);
    assert.match(d.text, /くわしくは主治医に/);
    assert.equal((await get('/labs/99')).status, 404);
  });
});
