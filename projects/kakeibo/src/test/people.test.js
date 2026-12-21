// 人ごとにデータを分ける：model の決まり・画面と URL・人の削除・今あるデータの移しかえ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../app.js';
import { BACKUP_NAME, createStore } from '../store.js';
import {
  ModelError,
  createItem,
  createPerson,
  removePerson,
  renamePerson,
  sanitize,
} from '../model.js';

const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000a2';
const PEOPLE = [
  { id: A, name: 'わが家' },
  { id: B, name: '実家' },
];

async function withApp(fn, saved = { people: PEOPLE, items: [] }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kakeibo-people-'));
  await writeFile(path.join(dir, 'kakeibo.json'), JSON.stringify(saved));
  const app = createAppServer({
    title: 'テスト家計簿',
    dataDir: dir,
    cookieName: 'c',
    fetchImpl: async () => ({ status: 204 }),
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  let who = A;
  const as = (id) => {
    who = id;
  };
  const headers = () => ({
    Cookie: `c=ok${who ? `; kakeibo_person=${who}` : ''}`,
    Origin: base,
  });
  const get = async (p) => {
    const r = await fetch(base + p, { headers: headers(), redirect: 'manual' });
    return { status: r.status, location: r.headers.get('location'), text: await r.text() };
  };
  const post = async (p, form = {}) => {
    const r = await fetch(base + p, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...headers(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
    return {
      status: r.status,
      location: r.headers.get('location'),
      cookie: r.headers.get('set-cookie'),
      text: await r.text(),
    };
  };
  const make = async (form, p = '/items') => {
    const r = await post(p, form.kind === 'income' ? { category: '給料', ...form } : form);
    assert.equal(r.status, 303);
    return r.location.split('/').pop();
  };
  const file = async () => JSON.parse(await readFile(path.join(dir, 'kakeibo.json'), 'utf8'));
  try {
    await fn({ get, post, make, as, dir, file });
  } finally {
    await new Promise((r) => app.close(r));
    await rm(dir, { recursive: true, force: true });
  }
}

test('人の決まり：名前だけ。作った順に並ぶ。空・長すぎは断る。名前を変えられる', () => {
  let { people } = createPerson([], { name: ' 一人目 ' });
  assert.equal(people[0].name, '一人目');
  people = createPerson(people, { name: '二人目' }).people;
  assert.deepEqual(
    people.map((p) => p.name),
    ['一人目', '二人目'],
  );
  assert.deepEqual(Object.keys(people[0]).sort(), ['id', 'name']);
  assert.throws(() => createPerson(people, { name: '  ' }), ModelError);
  assert.throws(() => createPerson(people, { name: 'あ'.repeat(31) }), ModelError);
  const renamed = renamePerson(people, people[1].id, { name: '新しい名前' });
  assert.equal(renamed[1].name, '新しい名前');
  assert.equal(renamed[0].name, '一人目');
  assert.throws(() => renamePerson(people, 'no', { name: 'x' }), ModelError);
});

test('人の削除（model）：項目がある人は名前の入れ直しが要る。その人の項目だけ消える', () => {
  const mk = (items, name, pid) =>
    createItem(items, { name, kind: 'expense', amount: '10' }, null, pid).items;
  let items = mk([], 'a1', A);
  items = mk(items, 'a2', A);
  items = mk(items, 'b1', B);
  const state = { people: PEOPLE, items };
  assert.throws(() => removePerson(state, A, ''), /名前が合いません/);
  assert.throws(() => removePerson(state, A, '実家'), /名前が合いません/);
  const out = removePerson(state, A, 'わが家');
  assert.deepEqual(
    out.people.map((p) => p.id),
    [B],
  );
  assert.deepEqual(
    out.items.map((i) => i.name),
    ['b1'],
  );
  // 項目が無い人は、入れ直しなしで消せる
  const empty = removePerson({ people: PEOPLE, items: [] }, B);
  assert.equal(empty.people.length, 1);
});

test('読み込み：人をまたぐ親は外す', () => {
  const base = { kind: 'expense', amount: 1, category: '', memo: '', date: '' };
  const items = sanitize([
    { ...base, id: 'p1', name: 'p1', personId: A },
    { ...base, id: 'c1', name: 'c1', personId: B, parentId: 'p1' },
  ]);
  assert.equal(items.find((i) => i.id === 'c1').parentId, null);
});

test('人を選ぶ：表紙のはじめる → 人を選ぶ画面 → 選ぶと印が付いてメニューへ', () =>
  withApp(async ({ get, post, as }) => {
    as(null);
    const cover = await get('/');
    assert.match(cover.text, /href="\/people">はじめる</);
    const page = await get('/people');
    assert.equal(page.status, 200);
    assert.match(page.text, /人を選ぶ/);
    assert.match(page.text, /人を追加/);
    assert.ok(page.text.indexOf('わが家') < page.text.indexOf('実家'));
    // 選んでいないときは、メニュー・一覧・新規作成から人を選ぶ画面へ
    for (const p of ['/menu', '/list', '/new', '/history']) {
      const r = await get(p);
      assert.equal(r.status, 302, p);
      assert.equal(r.location, '/people');
    }
    const sel = await post(`/people/${B}/select`);
    assert.equal(sel.status, 303);
    assert.equal(sel.location, '/menu');
    assert.match(sel.cookie, new RegExp(`kakeibo_person=${B}`));
    assert.match(sel.cookie, /HttpOnly/);
    as(B);
    const menu = await get('/menu');
    assert.match(menu.text, /いま：実家/);
    assert.match(menu.text, /href="\/new"/);
    // 画面の上に、いま誰のものかが出る
    assert.match((await get('/list')).text, /いま：実家/);
    assert.equal((await post('/people/00000000-0000-4000-8000-0000000000ff/select')).status, 404);
  }));

test('人の追加・名前の変更：追加と保存。空は同じ画面で断る', () =>
  withApp(async ({ get, post, file }) => {
    const bad = await post('/people', { name: ' ' });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /名前を入れてください/);
    assert.equal((await post('/people', { name: '友人' })).status, 303);
    let saved = await file();
    assert.deepEqual(
      saved.people.map((p) => p.name),
      ['わが家', '実家', '友人'],
    );
    assert.match((await get(`/people/${B}/edit`)).text, /value="実家"/);
    assert.equal((await post(`/people/${B}/edit`, { name: '親戚' })).status, 303);
    assert.equal((await post(`/people/${B}/edit`, { name: '' })).status, 400);
    saved = await file();
    assert.equal(saved.people[1].name, '親戚');
    assert.equal(saved.people[1].id, B);
  }));

test('人ごとに分かれる：一覧・分類のボタン・紐づけの候補・URL を直接開く', () =>
  withApp(async ({ get, post, make, as }) => {
    const inc = await make({ name: '収入わが家', kind: 'income', amount: '1000' });
    const exp = await make({ name: '支出わが家', kind: 'expense', amount: '100' });
    as(B);
    const other = await make({
      name: '収入実家',
      kind: 'income',
      amount: '500',
      category: '仕送り',
    });
    const list = (await get('/list')).text;
    assert.match(list, /収入実家/);
    assert.doesNotMatch(list, /収入わが家/);
    assert.match(list, /data-c="仕送り"/);
    assert.doesNotMatch(list, /data-c="給料"/);
    assert.doesNotMatch((await get('/list?q=%E5%8F%8E%E5%85%A5')).text, /収入わが家/);
    // 別の人の項目の URL は「見つかりません」（開く画面ぜんぶ）
    for (const suffix of ['', '/edit', '/child', '/link', '/delete']) {
      const r = await get(`/items/${inc}${suffix}`);
      assert.equal(r.status, 404, suffix);
      assert.match(r.text, /見つかりません/);
    }
    assert.equal((await post(`/items/${inc}/delete`)).status, 404);
    assert.equal(
      (await post(`/items/${inc}/edit`, { name: 'x', kind: 'income', amount: '1' })).status,
      404,
    );
    // 人をまたぐ紐づけは、サーバーが断る（画面に出る候補にも無い）
    as(A);
    assert.doesNotMatch((await get(`/items/${exp}/link`)).text, /収入実家/);
    assert.match((await get(`/items/${exp}/link`)).text, /収入わが家/);
    const cross = await post(`/items/${exp}/link`, { parentId: other });
    assert.equal(cross.status, 404);
    as(B);
    assert.equal((await post(`/items/${other}/link`, { parentId: inc })).status, 404);
    as(A);
    assert.doesNotMatch((await get(`/items/${exp}`)).text, /親：/);
    // 並び替えも、別の人の項目を含めると断る
    const exp2 = await make({ name: '支出わが家 2', kind: 'expense', amount: '100' });
    const bad = await post('/reorder', { parentId: '', ids: `${exp},${exp2},${other}` });
    assert.equal(bad.status, 400);
    const ok = await post('/reorder', { parentId: '', ids: `${exp2},${exp},${inc}` });
    assert.equal(ok.status, 204);
    const under = await post(`/items/${other}/child`, { name: 'x', kind: 'expense', amount: '1' });
    assert.equal(under.status, 404);
  }));

test('人の削除：確認の画面に項目の数が出る。名前を入れ直さないと消えない。消すと項目も消える', () =>
  withApp(async ({ get, post, make, as, file }) => {
    const a = await make({ name: '収入わが家', kind: 'income', amount: '1000' });
    await make({ name: '支出わが家', kind: 'expense', amount: '100' }, `/items/${a}/child`);
    as(B);
    await make({ name: '収入実家', kind: 'income', amount: '500' });
    const page = await get(`/people/${A}/delete`);
    assert.match(page.text, /わが家を削除します/);
    assert.match(page.text, /2 件/);
    assert.match(page.text, /name="confirm"/);
    const no = await post(`/people/${A}/delete`, { confirm: '' });
    assert.equal(no.status, 400);
    assert.match(no.text, /名前が合いません/);
    assert.equal((await post(`/people/${A}/delete`, { confirm: '実家' })).status, 400);
    assert.equal((await file()).items.length, 3);
    const yes = await post(`/people/${A}/delete`, { confirm: 'わが家' });
    assert.equal(yes.status, 303);
    const saved = await file();
    assert.deepEqual(
      saved.people.map((p) => p.name),
      ['実家'],
    );
    assert.deepEqual(
      saved.items.map((i) => i.name),
      ['収入実家'],
    );
    // 項目が無い人は、名前の入れ直しなしで消せる
    await post('/people', { name: '空の人' });
    const emptyId = (await file()).people.at(-1).id;
    const emptyPage = await get(`/people/${emptyId}/delete`);
    assert.doesNotMatch(emptyPage.text, /name="confirm"/);
    assert.match(emptyPage.text, /0 件/);
    assert.equal((await post(`/people/${emptyId}/delete`)).status, 303);
    assert.equal((await file()).people.length, 1);
    assert.equal((await get(`/people/${A}/edit`)).status, 404);
  }));

test('今あるデータ（人が無い形）：起動したとき「わが家」に全部入れ、元の写しを残す', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kakeibo-migrate-'));
  try {
    const legacy = {
      updatedAt: '2026-11-01T00:00:00.000Z',
      items: [
        { id: 'i1', name: '収入X', kind: 'income', amount: 100, category: '給料', parentId: null },
        { id: 'i2', name: '支出Y', kind: 'expense', amount: 50, category: '', parentId: 'i1' },
      ],
    };
    const original = JSON.stringify(legacy);
    await writeFile(path.join(dir, 'kakeibo.json'), original);
    const state = await createStore(dir).read();
    assert.equal(state.people.length, 1);
    assert.equal(state.people[0].name, 'わが家');
    assert.deepEqual(
      state.items.map((i) => [i.id, i.personId, i.parentId]),
      [
        ['i1', state.people[0].id, null],
        ['i2', state.people[0].id, 'i1'],
      ],
    );
    // 書き直したあと。元の写しは、元のまま残る
    assert.equal(await readFile(path.join(dir, BACKUP_NAME), 'utf8'), original);
    const saved = JSON.parse(await readFile(path.join(dir, 'kakeibo.json'), 'utf8'));
    assert.equal(saved.people[0].id, state.people[0].id);
    assert.equal(saved.updatedAt, legacy.updatedAt);
    assert.equal(saved.items.length, 2);
    // 2 回目の起動では、人を増やさず、写しも上書きしない
    const again = await createStore(dir).read();
    assert.deepEqual(again.people, state.people);
    assert.deepEqual((await readdir(dir)).sort(), [BACKUP_NAME, 'kakeibo.json'].sort());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('今あるデータ：アプリから開くと「わが家」の項目として見える', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kakeibo-migrate-app-'));
  try {
    const item = { id: 'i1', name: '昔の収入', kind: 'income', amount: 1, category: '給料' };
    await writeFile(path.join(dir, 'kakeibo.json'), JSON.stringify({ items: [item] }));
    const app = createAppServer({
      title: 'テスト',
      dataDir: dir,
      cookieName: 'c',
      fetchImpl: async () => ({ status: 204 }),
    });
    await new Promise((r) => app.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.address().port}`;
    try {
      const headers = { Cookie: 'c=ok', Origin: base };
      const page = await (await fetch(`${base}/people`, { headers })).text();
      assert.match(page, /わが家/);
      const id = JSON.parse(await readFile(path.join(dir, 'kakeibo.json'), 'utf8')).people[0].id;
      const list = await fetch(`${base}/list`, {
        headers: { ...headers, Cookie: `c=ok; kakeibo_person=${id}` },
      });
      assert.match(await list.text(), /昔の収入/);
    } finally {
      await new Promise((r) => app.close(r));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
