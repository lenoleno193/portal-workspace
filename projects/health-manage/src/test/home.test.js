import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { seed } from '../seed.js';
import { homeData } from '../home.js';
import { withApp } from './helper.js';

const NOW = { now: () => new Date(2026, 11, 21, 12, 0).getTime() };

test('ホーム：次の予約・画像アップロード・今年の医療費・基準値から外れた項目（高い・低い）', async () => {
  await withApp(NOW, async ({ get, dataDir }) => {
    seed(dataDir);
    const db = openDb(dataDir);
    // 低いものも出ることを確かめるため、ヘモグロビンの最新を低くする
    db.prepare(
      "UPDATE lab_results SET value = '11.0', judgement = '低い' WHERE lab_item_id = 3 AND date = '2026-12-03'",
    ).run();
    const d = homeData(db, '2026-12-21');
    db.close();
    assert.equal(d.next.date, '2027-01-14');
    assert.deepEqual(
      d.outs.map((i) => [i.name, i.latest.judgement]),
      [
        ['LDL コレステロール', '高い'],
        ['ヘモグロビン', '低い'],
      ],
    );

    const r = await get('/');
    assert.equal(r.status, 200);
    assert.match(r.text, /<h1>ホーム<\/h1>/);
    assert.match(r.text, /次の予約/);
    assert.match(r.text, /2027\/01\/14 10:30/);
    assert.match(r.text, /href="\/uploads">画像アップロード</);
    // 2026 年の料金：1200+640+1500+720+3000
    assert.match(r.text, /今年の医療費 7,060円/);
    assert.match(r.text, /LDL コレステロール<\/strong>　<span class="badge">高い/);
    assert.match(r.text, /ヘモグロビン<\/strong>　<span class="badge">低い/);
    assert.match(r.text, /脂質の一種の量の目安/);
    assert.match(r.text, /くわしくは主治医に/);
    assert.doesNotMatch(r.text, /総コレステロール<\/strong>/);
  });
});

test('ホーム：データが空でも開ける', async () => {
  await withApp(NOW, async ({ get }) => {
    const r = await get('/');
    assert.equal(r.status, 200);
    assert.match(r.text, /予約はありません/);
    assert.match(r.text, /今年の医療費 0円/);
    assert.match(r.text, /基準値から外れた項目はありません/);
  });
});

test('seed：画面ぜんぶで使えるサンプルが入る（予約・料金・検査結果・画像・手入力）', async () => {
  await withApp(NOW, async ({ get, dataDir }) => {
    assert.equal(seed(dataDir), true);
    assert.equal(seed(dataDir), false);
    for (const p of [
      '/',
      '/appointments',
      '/costs',
      '/labs',
      '/labs/2',
      '/templates',
      '/photos/1',
    ]) {
      assert.equal((await get(p)).status, 200, p);
    }
    const db = openDb(dataDir);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM images WHERE rotate = 90').get().c, 1);
    db.close();
    const costs = await get('/costs');
    assert.match(costs.text, /合計 7,060円/);
    assert.match(costs.text, /歯科/);
    const labs = await get('/labs');
    assert.match(labs.text, /LDL コレステロール<\/strong>　142 mg\/dL/);
  });
});
