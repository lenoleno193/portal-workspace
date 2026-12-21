// 画面とデータの保存を、実際に HTTP で確かめる（ログインは偽の確認で通す）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../app.js';
import { formatSavedDate, yen } from '../view.js';

const COOKIE = 'c';

const PID = '00000000-0000-4000-8000-0000000000a1';
const PID2 = '00000000-0000-4000-8000-0000000000a2';
const PEOPLE = [
  { id: PID, name: 'わが家' },
  { id: PID2, name: '実家' },
];

// 人を 2 人（わが家・実家）置いて、わが家を選んだ状態で始める
async function withApp(fn, { title = 'テスト家計簿', people = PEOPLE, selected = PID } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kakeibo-'));
  await writeFile(path.join(dir, 'kakeibo.json'), JSON.stringify({ people, items: [] }));
  const app = createAppServer({
    title,
    dataDir: dir,
    cookieName: COOKIE,
    fetchImpl: async () => ({ status: 204 }),
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  // 選んでいる人は cookie で渡す（as で別の人に切りかえて使える）
  const withPerson = (pid) => ({
    Cookie: `${COOKIE}=ok${pid ? `; kakeibo_person=${pid}` : ''}`,
    Origin: base,
  });
  let headers = withPerson(selected);
  const as = (pid) => {
    headers = withPerson(pid);
  };
  const get = async (p) => {
    const r = await fetch(base + p, { headers, redirect: 'manual' });
    return { status: r.status, location: r.headers.get('location'), text: await r.text() };
  };
  const post = async (p, form = {}, extra = {}) => {
    const r = await fetch(base + p, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...headers, ...extra, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
    return {
      status: r.status,
      location: r.headers.get('location'),
      cookie: r.headers.get('set-cookie'),
      text: await r.text(),
    };
  };
  // 作って、移動先の id を返す
  const make = async (form, p = '/items') => {
    const r = await post(p, form.kind === 'income' ? { category: '給料', ...form } : form);
    assert.equal(r.status, 303);
    return r.location.split('/').pop();
  };
  try {
    await fn({ get, post, make, dir, as });
  } finally {
    await new Promise((r) => app.close(r));
    await rm(dir, { recursive: true, force: true });
  }
}

const noNull = (text) => {
  assert.doesNotMatch(text, /\bnull\b/);
  assert.doesNotMatch(text, /undefined/);
  assert.doesNotMatch(text, /NaN/);
};

test('金額は 3 桁ごとにカンマ', () => {
  assert.equal(yen(0), '0');
  assert.equal(yen(1234567), '1,234,567');
  assert.equal(yen(-1000), '-1,000');
});

test('最終更新日の出し方：日時があれば「年月日」、無い・読めないときは空', () => {
  assert.equal(formatSavedDate(new Date(2026, 0, 5, 12).toISOString()), '2026年1月5日');
  assert.equal(formatSavedDate(new Date(2026, 11, 20, 9).toISOString()), '2026年12月20日');
  for (const bad of [null, undefined, '', 'ばつ', 123]) assert.equal(formatSavedDate(bad), '');
});

test('表紙：データが無いときは「まだありません」。null や undefined は出ない', () =>
  withApp(async ({ get }) => {
    const r = await get('/');
    assert.equal(r.status, 200);
    noNull(r.text);
    assert.match(r.text, /class="illust"/);
    assert.match(r.text, /<h1>テスト家計簿<\/h1>/);
    assert.match(r.text, /最終更新日：まだありません/);
    assert.match(r.text, /href="\/people">はじめる</);
    assert.doesNotMatch(r.text, /未割り当て|財源/);
  }));

test('表紙：保存すると最終更新日が出る。お知らせは出ない', () =>
  withApp(async ({ get, make }) => {
    await make({ name: '支出旅行', kind: 'expense', amount: '200' });
    const r = await get('/');
    assert.match(r.text, /最終更新日：\d{4}年\d{1,2}月\d{1,2}日/);
    assert.doesNotMatch(r.text, /未割り当て|財源が未設定/);
    noNull(r.text);
  }));

test('メニュー：新規作成・一覧・履歴の 3 つ。履歴は「準備中です」', () =>
  withApp(async ({ get }) => {
    const m = await get('/menu');
    for (const [href, label] of [
      ['/new', '新規作成'],
      ['/list', '一覧'],
      ['/history', '履歴'],
    ]) {
      assert.match(m.text, new RegExp(`href="${href}">${label}<`));
    }
    assert.equal((m.text.match(/class="btn/g) ?? []).length, 3);
    const r = await get('/history');
    assert.equal(r.status, 200);
    assert.match(r.text, /準備中です/);
  }));

test('一覧：木の形で出る。最初は 1 段目だけ開き、名前は項目の画面へのリンク', () =>
  withApp(async ({ get, make }) => {
    const a = await make({ name: '収入A', kind: 'income', amount: '1000' });
    const b = await make({ name: '支出B', kind: 'expense', amount: '300' }, `/items/${a}/child`);
    await make({ name: '支出C', kind: 'expense', amount: '100' }, `/items/${b}/child`);
    await make({ name: '支出D', kind: 'expense', amount: '50' });
    const t = (await get('/list')).text;
    noNull(t);
    assert.match(t, new RegExp(`href="/items/${a}"`));
    assert.match(t, /<details open><summary/);
    assert.match(t, /<details><summary/);
    assert.match(t, /財源が未設定です/);
    assert.match(t, /type="search"/);
  }));

test('一覧の検索：親まで残して開く。空で元に戻る。無ければ「見つかりませんでした」', () =>
  withApp(async ({ get, make }) => {
    const a = await make({ name: '収入A', kind: 'income', amount: '1000' });
    const b = await make({ name: '支出B', kind: 'expense', amount: '300' }, `/items/${a}/child`);
    await make(
      { name: '支出C', kind: 'expense', amount: '100', category: '食費' },
      `/items/${b}/child`,
    );
    await make({ name: '支出D', kind: 'expense', amount: '50' });
    const hit = (await get(`/list?q=${encodeURIComponent('食費')}`)).text;
    assert.match(hit, /収入A/);
    assert.match(hit, /支出B/);
    assert.match(hit, /支出C/);
    assert.doesNotMatch(hit, /支出D/);
    assert.doesNotMatch(hit, /<details><summary/);
    assert.match((await get('/list?q=')).text, /支出D/);
    const none = await get(`/list?q=${encodeURIComponent('ありえない')}`);
    assert.match(none.text, /見つかりませんでした/);
    noNull(none.text);
  }));

test('画面に null や undefined が出ない（空の一覧・任意の欄が空・表示名なし）', () =>
  withApp(async ({ get, make }) => {
    const empty = await get('/list');
    noNull(empty.text);
    const a = await make({ name: '収入A', kind: 'income', amount: '1000' });
    const b = await make({ name: '支出B', kind: 'expense', amount: '300' }, `/items/${a}/child`);
    for (const p of [
      '/',
      '/menu',
      '/list',
      '/history',
      '/list?q=%E3%81%82',
      '/new',
      `/items/${a}`,
      `/items/${a}/edit`,
      `/items/${a}/child`,
      `/items/${a}/delete`,
      `/items/${b}`,
      `/items/${b}/edit`,
      `/items/${b}/link`,
    ]) {
      const r = await get(p);
      assert.equal(r.status, 200, p);
      noNull(r.text);
    }
  }));

test('表示名が無くても null と出ない', () =>
  withApp(
    async ({ get }) => {
      const r = await get('/list');
      noNull(r.text);
      assert.match(r.text, /<h1>一覧<\/h1>/);
    },
    { title: null },
  ));

test('作る・開く・内訳を追加：収入・支出合計・残りが出て、保存ファイルができる', () =>
  withApp(async ({ get, make, dir }) => {
    const a = await make({ name: '収入A', kind: 'income', amount: '1000000', category: '分類X' });
    await make({ name: '支出B', kind: 'expense', amount: '300000' }, `/items/${a}/child`);
    const page = await get(`/items/${a}`);
    assert.match(page.text, /class="big"[\s\S]*1,000,000円[\s\S]*300,000円[\s\S]*700,000円/);
    assert.doesNotMatch(page.text, /未割り当て/);
    const kid = await get(`/items/${a}`);
    assert.match(kid.text, /内訳 0 \/ 300,000（未入力 300,000）/);
    assert.match(page.text, /支出B/);
    assert.match(page.text, /内訳を追加/);
    const list = await get('/list');
    assert.match(list.text, /1,000,000円/);
    assert.doesNotMatch(list.text, /財源が未設定です/);
    const saved = JSON.parse(await readFile(path.join(dir, 'kakeibo.json'), 'utf8'));
    assert.equal(saved.items.length, 2);
  }));

test('マイナスなら「〇〇円多く出ています」と出る', () =>
  withApp(async ({ get, make }) => {
    const a = await make({ name: '収入A', kind: 'income', amount: '1000' });
    await make({ name: '支出B', kind: 'expense', amount: '1500' }, `/items/${a}/child`);
    const page = await get(`/items/${a}`);
    assert.match(page.text, /-500円/);
    assert.match(page.text, /収入より 500円多く出ています/);
    noNull(page.text);
    assert.match((await get('/list')).text, /500円多く出ています/);
  }));

test('財源の警告：親が無い支出に出て、収入に紐づけると消える', () =>
  withApp(async ({ get, post, make }) => {
    const income = await make({ name: '収入A', kind: 'income', amount: '1000' });
    const e = await make({ name: '支出旅行', kind: 'expense', amount: '200' });
    assert.match((await get('/list')).text, /財源が未設定です/);
    assert.match((await get(`/items/${e}`)).text, /財源が未設定です/);
    const r = await post(`/items/${e}/link`, { parentId: income });
    assert.equal(r.status, 303);
    assert.doesNotMatch((await get(`/items/${e}`)).text, /財源が未設定です/);
  }));

test('サーバー側でも断る：親は 1 つだけ・自分の子孫は親にできない・収入は親を持てない', () =>
  withApp(async ({ get, post, make }) => {
    const income = await make({ name: '収入A', kind: 'income', amount: '1000' });
    const a = await make({ name: '支出B', kind: 'expense', amount: '300' });
    const b = await make({ name: '支出C', kind: 'expense', amount: '100' }, `/items/${a}/child`);
    const other = await make({ name: '支出D', kind: 'expense', amount: '1000' });
    const cycle = await post(`/items/${a}/link`, { parentId: b });
    assert.equal(cycle.status, 400);
    assert.match(cycle.text, /自分の子孫は親にできません/);
    await post(`/items/${a}/link`, { parentId: income });
    const second = await post(`/items/${a}/link`, { parentId: other });
    assert.equal(second.status, 409);
    assert.match(second.text, /紐づけ解除/);
    const inc = await post(`/items/${income}/link`, { parentId: other });
    assert.equal(inc.status, 400);
    // 解除のあとなら付け替えられる
    await post(`/items/${a}/unlink`);
    assert.equal((await post(`/items/${a}/link`, { parentId: other })).status, 303);
    noNull((await get(`/items/${a}/link`)).text);
  }));

test('入力の誤りは同じ画面に理由を出し、入れた値を残す。保存はしない', () =>
  withApp(async ({ get, post }) => {
    const r = await post('/items', { name: '支出<B>', kind: 'expense', amount: 'abc' });
    assert.equal(r.status, 400);
    assert.match(r.text, /円の整数/);
    assert.match(r.text, /value="支出&#60;B&#62;"/);
    assert.doesNotMatch((await get('/list')).text, /支出B/);
  }));

test('削除：確認は画面の中。子ごと消える。ブラウザの確認の窓は使わない', () =>
  withApp(async ({ get, post, make }) => {
    const a = await make({ name: '収入A', kind: 'income', amount: '1000' });
    const b = await make({ name: '支出B', kind: 'expense', amount: '300' }, `/items/${a}/child`);
    await make({ name: '支出C', kind: 'expense', amount: '100' }, `/items/${b}/child`);
    const confirm = await get(`/items/${b}/delete`);
    assert.match(confirm.text, /2 件|1 件/);
    assert.doesNotMatch(confirm.text, /confirm\(|<script(?![^>]*src=)|onclick/);
    const r = await post(`/items/${b}/delete`);
    assert.equal(r.location, `/items/${a}`);
    const after = await get(`/items/${a}`);
    assert.doesNotMatch(after.text, /支出B|支出C/);
    assert.match(after.text, /1,000円/);
  }));

test('並び替え：≡ があり、移動ボタンは無い。保存した順で出る。違う親は断る', () =>
  withApp(async ({ get, post, make }) => {
    const a = await make({ name: '収入A', kind: 'income', amount: '1000' });
    const b = await make({ name: '支出B', kind: 'expense', amount: '1' }, `/items/${a}/child`);
    const c = await make({ name: '支出C', kind: 'expense', amount: '1' }, `/items/${a}/child`);
    const x = await make({ name: '収入X', kind: 'income', amount: '1' });
    const page = (await get(`/items/${a}`)).text;
    assert.doesNotMatch(page, /上に移動|下に移動/);
    assert.equal(page.match(/class="grip"/g).length, 2); // 見出しの項目には出さない
    assert.match(page, new RegExp(`data-parent="${a}"`));
    assert.match((await get('/list')).text, /class="grip"/);
    const order = async () => {
      const t = (await get(`/items/${a}`)).text;
      return t.indexOf('支出B') < t.indexOf('支出C');
    };
    assert.equal(await order(), true);
    const ok = await post('/reorder', { parentId: a, ids: `${c},${b}` });
    assert.equal(ok.status, 204);
    assert.equal(await order(), false);
    const bad = await post('/reorder', { parentId: a, ids: `${c},${x}` });
    assert.equal(bad.status, 400);
    assert.equal(await order(), false);
    const top = await post('/reorder', { parentId: '', ids: `${x},${a}` });
    assert.equal(top.status, 204);
    const list = (await get('/list')).text;
    assert.ok(list.indexOf('収入X') < list.indexOf('収入A'));
    assert.equal((await post('/reorder', { parentId: '', ids: `${x}` })).status, 400);
    assert.equal((await post(`/items/${c}/up`)).status, 404);
  }));

test('検索の欄だけ（検索ボタン無し）。入力で差し替える部分だけを返せる', () =>
  withApp(async ({ get, make }) => {
    await make({ name: '収入A', kind: 'income', amount: '1000' });
    await make({ name: '支出D', kind: 'expense', amount: '50' });
    const t = (await get('/list')).text;
    assert.match(t, /type="search"/);
    assert.doesNotMatch(t, /<button class="main">検索/);
    assert.match(t, /<script src="\/client.js"/);
    const part = (await get('/list?part=1&q=D')).text;
    assert.doesNotMatch(part, /<html|収入A/);
    assert.match(part, /支出D/);
    assert.match((await get('/list?part=1&q=zzz')).text, /見つかりませんでした/);
    const js = await get('/client.js');
    assert.equal(js.status, 200);
    assert.match(js.text, /pointerdown/);
  }));

test('編集：値が変わる。名前の中の記号は無害にして出す', () =>
  withApp(async ({ get, post, make }) => {
    const a = await make({ name: '収入A', kind: 'income', amount: '1000' });
    const r = await post(`/items/${a}/edit`, {
      name: '<b>収入A2</b>',
      kind: 'income',
      amount: '2000',
      category: '給料',
      memo: 'メモ',
    });
    assert.equal(r.status, 303);
    const page = await get(`/items/${a}`);
    assert.match(page.text, /&#60;b&#62;収入A2/);
    assert.doesNotMatch(page.text, /<b>収入A2/);
    assert.match(page.text, /2,000円/);
  }));

test('分類：サーバー側でも断る。入れた値は残る。選ぶ一覧は多い順。前からある空の収入は注意を出す', () =>
  withApp(async ({ get, post, make }) => {
    const bad = await post('/items', { name: '収入A', kind: 'income', amount: '1000' });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /収入は分類を入れてください/);
    assert.match(bad.text, /value="収入A"/);
    assert.equal(
      (await post('/items', { name: '支出B', kind: 'expense', amount: '5' })).status,
      303,
    );
    await make({ name: '収入C', kind: 'income', amount: '1', category: '  ボーナス ' });
    await make({ name: '収入D', kind: 'income', amount: '1', category: 'ボーナス' });
    await make({ name: '支出E', kind: 'expense', amount: '1', category: '食費' });
    const form = (await get('/new')).text;
    assert.match(
      form,
      /<datalist id="categories"><option value="ボーナス"><\/option><option value="食費">/,
    );
  }));

test('分類：前からある（分類が空の）収入は、消えずに残り、「分類が未設定です」と出る', () =>
  withApp(async ({ get, dir }) => {
    const id = '00000000-0000-4000-8000-000000000001';
    const old = { id, name: '収入Z', kind: 'income', amount: 10, category: '', parentId: null };
    const saved = { people: PEOPLE, items: [{ ...old, personId: PID }] };
    await writeFile(path.join(dir, 'kakeibo.json'), JSON.stringify(saved));
    assert.match((await get('/list')).text, /分類が未設定です/);
    assert.match((await get(`/items/${id}`)).text, /分類が未設定です/);
  }));
