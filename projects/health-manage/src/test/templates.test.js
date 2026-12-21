import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../db.js';
import {
  proposeFields,
  initWizard,
  planLinks,
  needsLinkStep,
  newLabNames,
  applyAutoLinks,
  registerTemplate,
} from '../templates.js';
import { listLabItems, findLabItem, similarLabItems, normalizeName } from '../store.js';
import { withApp, PNG } from './helper.js';

const labRead = {
  ok: true,
  kind: '採血結果',
  date: '2026-12-03',
  provider: { name: 'テスト病院', kind: '病院' },
  items: [
    { name: 'γGTP', value: '30', unit: 'U/L', low: 10, high: 50, judgement: 'なし' },
    { name: 'AST', value: '20', unit: 'U/L', low: 10, high: 40, judgement: 'なし' },
  ],
  qr: { found: false, text: '' },
  seconds: 1,
};
const feeRead = {
  ok: true,
  kind: '領収書',
  date: '2026-12-03',
  provider: { name: 'テスト薬局', kind: '薬局' },
  fee: 640,
  qr: { found: false, text: '' },
  seconds: 1,
};

const seedItem = (db, name, unit = '', aliases = []) =>
  db
    .prepare('INSERT INTO lab_items (name, unit, description, aliases) VALUES (?, ?, ?, ?)')
    .run(name, unit, '前の説明', JSON.stringify(aliases));

test('normalizeName・findLabItem・similarLabItems：書き方の違いを見分ける', () => {
  assert.equal(normalizeName(' γ-ＧＴ '), 'γgt');
  const items = [
    { id: 1, name: 'γ-GT', aliases: ['ガンマGT'] },
    { id: 2, name: 'AST', aliases: [] },
  ];
  assert.equal(findLabItem(items, 'γ GT').id, 1);
  assert.equal(findLabItem(items, 'ガンマ-GT').id, 1);
  assert.equal(findLabItem(items, 'γGTP'), null);
  assert.deepEqual(
    similarLabItems(items, 'γGTP').map((i) => i.id),
    [1],
  );
  assert.deepEqual(similarLabItems(items, 'ALT'), []);
});

test('proposeFields：紙の種類ごとに、項目と決まった柱を出す', () => {
  const appt = proposeFields({
    kind: '予約票',
    appointments: [{ date: '2027-01-01', department: '内科', note: '' }],
    fee: 1000,
  });
  assert.deepEqual(
    appt.map((f) => [f.name, f.column]),
    [
      ['予約日', 'appointment_date'],
      ['診療科', 'department'],
      ['料金', 'fee'],
    ],
  );
  assert.deepEqual(proposeFields(feeRead), [{ name: '料金', column: 'fee' }]);
  assert.deepEqual(
    proposeFields(labRead).map((f) => f.name),
    ['γGTP', 'AST'],
  );
  assert.deepEqual(proposeFields({ kind: '処方箋' }), []);
});

test('同じ検査のつなぎ：同名は自動、似たものは確認、なければ新しい項目', () => {
  const items = [
    { id: 1, name: 'γ-GT', aliases: [] },
    { id: 2, name: 'AST', aliases: [] },
  ];
  const w = initWizard(labRead);
  w.fields[1].name = 'ast'; // 大文字小文字の違いは同じ項目
  const plan = planLinks(items, w);
  assert.equal(plan[0].auto, null);
  assert.equal(plan[0].candidates[0].id, 1);
  assert.equal(plan[1].auto.id, 2);
  assert.equal(needsLinkStep(plan), true);
  applyAutoLinks(items, w);
  assert.equal(w.links.ast, 2);
  assert.equal('γGTP' in w.links, false);
  assert.deepEqual(newLabNames(w), ['γGTP']);
});

test('registerTemplate：新しい項目と別名を残し、同じ登録は断る', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'health-reg-'));
  const db = openDb(dir);
  try {
    seedItem(db, 'γ-GT', 'U/L');
    const w = initWizard(labRead);
    w.links = { γGTP: 1, AST: 'new' };
    w.descriptions = { AST: '肝臓の目安' };
    const { templateId } = registerTemplate(db, w, labRead);
    assert.ok(templateId > 0);
    const items = listLabItems(db);
    assert.deepEqual(items[0].aliases, ['γGTP']);
    const ast = items.find((i) => i.name === 'AST');
    assert.equal(ast.description, '肝臓の目安');
    assert.equal(ast.unit, 'U/L');
    const fields = JSON.parse(db.prepare('SELECT fields FROM templates').get().fields);
    assert.deepEqual(
      fields.map((f) => [f.name, f.labItemId]),
      [
        ['γGTP', 1],
        ['AST', ast.id],
      ],
    );
    assert.throws(() => registerTemplate(db, w, labRead), /exists/);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM templates').get().c, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('テンプレート登録：採血結果の紙を 5 つの手順で登録できる', async () => {
  const described = [];
  await withApp(
    {
      readImage: async () => labRead,
      describeItems: async (names) => {
        described.push(names);
        return { ok: true, descriptions: { AST: '肝臓の目安。くわしくは主治医に' } };
      },
    },
    async ({ get, postForm, upload, dataDir }) => {
      const db = openDb(dataDir);
      seedItem(db, 'γ-GT', 'U/L');
      db.close();

      const up = JSON.parse((await upload(PNG, 'a.png', 'template')).text);
      assert.equal(up.ok, true);
      const base = `/templates/new/${up.id}`;

      // ① 提案
      const s1 = await get(base);
      assert.equal(s1.status, 200);
      assert.match(s1.text, /テスト病院/);
      assert.match(s1.text, /value="採血結果" selected/);
      const p1 = await postForm(`${base}/1`, {
        providerName: 'テスト病院',
        providerKind: '病院',
        paperKind: '採血結果',
      });
      assert.equal(p1.location, `${base}/2`);

      // ② 項目を選ぶ
      const s2 = await get(`${base}/2`);
      assert.match(s2.text, /γGTP/);
      const p2 = await postForm(`${base}/2`, { f: ['0', '1'] });
      assert.equal(p2.location, `${base}/3`);

      // ③ 同じ検査をつなぐ
      const s3 = await get(`${base}/3`);
      assert.match(s3.text, /「γGTP」は、前の「γ-GT」と同じですか？/);
      const p3 = await postForm(`${base}/3`, { same_0_1: 'yes' });
      assert.equal(p3.location, `${base}/4`);

      // ④ 意味の説明
      const s4 = await get(`${base}/4`);
      assert.match(s4.text, /肝臓の目安/);
      await get(`${base}/4`);
      assert.deepEqual(described, [['AST']]); // 作るのは 1 回だけ
      const p4 = await postForm(`${base}/4`, { d0: '肝臓の目安（直した）' });
      assert.equal(p4.location, `${base}/5`);

      // ⑤ 登録
      const s5 = await get(`${base}/5`);
      assert.match(s5.text, /γGTP、AST/);
      const p5 = await postForm(`${base}/5`);
      assert.equal(p5.location, '/templates');

      const list = await get('/templates');
      assert.match(list.text, /テスト病院/);
      assert.match(list.text, /肝臓の目安（直した）/);
      const db2 = openDb(dataDir);
      assert.equal(db2.prepare('SELECT COUNT(*) AS c FROM templates').get().c, 1);
      assert.equal(db2.prepare('SELECT COUNT(*) AS c FROM lab_items').get().c, 2);
      db2.close();
      // 見本だけの画像は残さない
      assert.equal((await get(`/pending/${up.id}/photo`)).status, 404);
    },
  );
});

test('テンプレート登録：料金だけの紙は、同じ検査と意味の説明を飛ばす', async () => {
  let called = 0;
  await withApp(
    {
      readImage: async () => feeRead,
      describeItems: async () => {
        called++;
        return { ok: true, descriptions: {} };
      },
    },
    async ({ get, postForm, upload, dataDir }) => {
      const up = JSON.parse((await upload(PNG, 'r.png', 'template')).text);
      const base = `/templates/new/${up.id}`;
      assert.match((await get(base)).text, /テスト薬局/);
      await postForm(`${base}/1`, {
        providerName: 'テスト薬局',
        providerKind: '薬局',
        paperKind: '領収書',
      });
      const s2 = await get(`${base}/2`);
      assert.match(s2.text, /料金/);
      assert.match(s2.text, /→ 料金/); // 決まった柱につなぐ
      assert.match(s2.text, /3 同じ検査（不要）/);
      const p2 = await postForm(`${base}/2`, { f: '0' });
      assert.equal(p2.location, `${base}/5`);
      assert.equal((await postForm(`${base}/5`)).location, '/templates');
      assert.equal(called, 0);
      const db = openDb(dataDir);
      const t = db.prepare('SELECT fields, paper_kind FROM templates').get();
      db.close();
      assert.equal(t.paper_kind, '領収書');
      assert.deepEqual(JSON.parse(t.fields), [{ name: '料金', column: 'fee' }]);
    },
  );
});

test('テンプレート登録：説明が作れなくても手入力で進める。画像でない物は断る', async () => {
  await withApp(
    {
      readImage: async () => labRead,
      describeItems: async () => ({ ok: false, error: '時間切れです' }),
    },
    async ({ get, postForm, upload }) => {
      const bad = await upload(Buffer.from('not an image'), 'x.txt', 'template');
      assert.equal(bad.status, 400);
      const up = JSON.parse((await upload(PNG, 'a.png', 'template')).text);
      const base = `/templates/new/${up.id}`;
      await get(base);
      await postForm(`${base}/1`, {
        providerName: 'テスト病院',
        providerKind: '病院',
        paperKind: '採血結果',
      });
      assert.equal((await postForm(`${base}/2`, { f: ['0', '1'] })).location, `${base}/4`);
      const s4 = await get(`${base}/4`);
      assert.match(s4.text, /説明を作れませんでした/);
      await postForm(`${base}/4`, { d0: '手で書いた説明', d1: '' });
      await postForm(`${base}/5`);
      assert.match((await get('/templates')).text, /手で書いた説明/);
      // 同じ出し手・同じ紙の種類は二重に登録しない
      const up2 = JSON.parse((await upload(PNG, 'b.png', 'template')).text);
      const base2 = `/templates/new/${up2.id}`;
      await get(base2);
      await postForm(`${base2}/2`, { f: ['0', '1'] });
      const dup = await postForm(`${base2}/5`);
      assert.match(dup.text, /すでに登録されています/);
    },
  );
});
