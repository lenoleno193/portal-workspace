import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { withApp } from './helper.js';

const NOW = { now: () => new Date(2026, 11, 21, 12, 0).getTime() };

test('手入力：写真なしの予約と料金が、一覧と合計に出る', async () => {
  await withApp(NOW, async ({ get, postForm, dataDir }) => {
    const page = await get('/manual');
    assert.equal(page.status, 200);
    assert.match(page.text, /<h1>手入力<\/h1>/);
    assert.match(page.text, /action="\/manual\/appointment"/);
    assert.match(page.text, /action="\/manual\/fee"/);
    // 採血結果と薬の入口は無い
    assert.doesNotMatch(page.text, /action="\/manual\/(lab|medicine)/);

    // 新しい出し手で予約
    const a = await postForm('/manual/appointment', {
      date: '2027-02-10',
      time: '15:00',
      department: '歯科',
      note: '歯石の除去',
      provider: 'new',
      newName: 'テスト歯科',
      newKind: '歯科',
    });
    assert.equal(a.location, '/appointments?added=1');
    // 既存の出し手で料金（写真なし）
    const f = await postForm('/manual/fee', {
      date: '2026-12-10',
      amount: '3000',
      provider: '1',
    });
    assert.equal(f.location, '/costs?year=2026');

    const appts = await get('/appointments');
    assert.match(appts.text, /2027\/02\/10 15:00/);
    assert.match(appts.text, /歯石の除去/);
    assert.doesNotMatch(appts.text, /\/photos\//); // 画像なし
    const costs = await get('/costs');
    assert.match(costs.text, /合計 3,000円/);
    assert.match(costs.text, /テスト歯科 3,000円/);

    const db = openDb(dataDir);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM images').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM visits').get().c, 2);
    db.close();
  });
});

test('手入力：足りない・不正な入力は断る。採血と薬の入口は 404', async () => {
  await withApp(NOW, async ({ postForm, request, get, dataDir }) => {
    const bad = [
      ['/manual/appointment', { date: '', provider: 'new', newName: 'X' }],
      ['/manual/appointment', { date: '2027-02-30', provider: 'new', newName: 'X' }],
      ['/manual/appointment', { date: '2027-02-10', provider: 'new', newName: '' }],
      ['/manual/appointment', { date: '2027-02-10', provider: '99' }],
      [
        '/manual/appointment',
        { date: '2027-02-10', time: 'あした', provider: 'new', newName: 'X' },
      ],
      ['/manual/fee', { date: '2026-12-10', amount: '-5', provider: 'new', newName: 'X' }],
      ['/manual/fee', { date: '2026-12-10', amount: '', provider: 'new', newName: 'X' }],
      ['/manual/fee', { date: '2026-12-10', amount: '12.5', provider: 'new', newName: 'X' }],
    ];
    for (const [path, fields] of bad) {
      const r = await postForm(path, fields);
      assert.equal(r.status, 400, `${path} ${JSON.stringify(fields)}`);
    }
    const db = openDb(dataDir);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM appointments').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM fees').get().c, 0);
    db.close();
    for (const p of ['/manual/lab', '/manual/medicine', '/manual/lab_results']) {
      assert.equal((await postForm(p, { date: '2026-12-10' })).status, 404, p);
      assert.equal((await get(p)).status, 404, p);
    }
    // ログインと Origin の確認は手入力にも効く
    assert.equal((await request('POST', '/manual/fee', { body: '', origin: false })).status, 403);
    assert.equal((await request('POST', '/manual/fee', { body: '', login: false })).status, 401);
  });
});
