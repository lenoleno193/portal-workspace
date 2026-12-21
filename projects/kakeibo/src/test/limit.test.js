// 親の額を超える操作の決まり（モデルと、サーバー側の確認）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ModelError, createItem, link, unallocated, updateItem } from '../model.js';
import { createAppServer } from '../app.js';

const f = (name, kind, amount) => ({
  name,
  kind,
  amount: String(amount),
  category: kind === 'income' ? '給料' : '',
});
function add(items, input, parentId = null) {
  const r = createItem(items, input, parentId);
  return { items: r.items, id: r.item.id };
}
const throwsModel = (fn, re) =>
  assert.throws(fn, (e) => e instanceof ModelError && re.test(e.message));

// 旅行 20,000 円の下に宿 6,000 円
function trip() {
  const p = add([], f('旅行', 'expense', 20000));
  const c = add(p.items, f('宿', 'expense', 6000), p.id);
  return { items: c.items, parent: p.id, child: c.id };
}

test('親が支出：内訳を追加で超えるなら断る。ちょうど同じ額なら入れられる', () => {
  const { items, parent } = trip();
  throwsModel(
    () => createItem(items, f('食事', 'expense', 14001), parent),
    /旅行の額 20,000 円を超えます（あと 14,000 円まで）/,
  );
  assert.doesNotThrow(() => createItem(items, f('食事', 'expense', 14000), parent));
});

test('親が支出：紐づけで超えるなら断る。ちょうど同じ額なら入れられる', () => {
  const t = trip();
  const big = add(t.items, f('食事A', 'expense', 14001));
  const ok = add(big.items, f('食事B', 'expense', 14000));
  throwsModel(() => link(ok.items, big.id, t.parent), /あと 14,000 円まで/);
  assert.doesNotThrow(() => link(ok.items, ok.id, t.parent));
});

test('親が支出：子の額を上げて超えるなら断る。ちょうど同じ額・下げるのは通す', () => {
  const t = trip();
  const s = add(t.items, f('食事', 'expense', 4000), t.parent);
  throwsModel(() => updateItem(s.items, t.child, f('宿', 'expense', 16001)), /あと 16,000 円まで/);
  assert.doesNotThrow(() => updateItem(s.items, t.child, f('宿', 'expense', 16000)));
  assert.doesNotThrow(() => updateItem(s.items, t.child, f('宿', 'expense', 1)));
});

test('親が支出：親の額を子の合計より小さくするなら断る。ちょうど同じ額なら通す', () => {
  const t = trip();
  const s = add(t.items, f('食事', 'expense', 4000), t.parent);
  throwsModel(
    () => updateItem(s.items, t.parent, f('旅行', 'expense', 9999)),
    /10,000 円より小さくできません/,
  );
  assert.doesNotThrow(() => updateItem(s.items, t.parent, f('旅行', 'expense', 10000)));
});

test('親が収入：超えても入れられる（4 つの操作とも）', () => {
  let s = add([], f('給料', 'income', 1000));
  const inc = s.id;
  s = add(s.items, f('支出A', 'expense', 800), inc);
  const a = s.id;
  s = add(s.items, f('支出B', 'expense', 500), inc);
  assert.equal(unallocated(s.items, inc), -300);
  s = add(s.items, f('支出C', 'expense', 100));
  assert.doesNotThrow(() => link(s.items, s.id, inc));
  assert.doesNotThrow(() => updateItem(s.items, a, f('支出A', 'expense', 2000)));
  assert.doesNotThrow(() => updateItem(s.items, inc, f('給料', 'income', 10)));
});

test('サーバー側でも断る。入れた値は残る。収入が親なら警告を出したまま', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kakeibo-limit-'));
  const pid = '00000000-0000-4000-8000-0000000000a1';
  const saved = { people: [{ id: pid, name: 'わが家' }], items: [] };
  await writeFile(path.join(dir, 'kakeibo.json'), JSON.stringify(saved));
  const app = createAppServer({
    title: 'テスト',
    dataDir: dir,
    cookieName: 'c',
    fetchImpl: async () => ({ status: 204 }),
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  const headers = { Cookie: `c=ok; kakeibo_person=${pid}`, Origin: base };
  const post = async (p, form) => {
    const r = await fetch(base + p, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
    return { status: r.status, location: r.headers.get('location'), text: await r.text() };
  };
  const make = async (form, p = '/items') => (await post(p, form)).location.split('/').pop();
  try {
    const p = await make(f('旅行', 'expense', 20000));
    await make(f('宿', 'expense', 6000), `/items/${p}/child`);
    const r = await post(`/items/${p}/child`, f('食事', 'expense', 14001));
    assert.equal(r.status, 400);
    assert.match(r.text, /旅行の額 20,000 円を超えます（あと 14,000 円まで）/);
    assert.match(r.text, /value="14001"/);
    assert.equal((await post(`/items/${p}/child`, f('食事', 'expense', 14000))).status, 303);
    const e = await post(`/items/${p}/edit`, f('旅行', 'expense', 100));
    assert.equal(e.status, 400);
    assert.match(e.text, /小さくできません/);
    const inc = await make(f('給料', 'income', 1000));
    await make(f('支出', 'expense', 1500), `/items/${inc}/child`);
    const page = await (await fetch(`${base}/items/${inc}`, { headers })).text();
    assert.match(page, /収入より 500円多く出ています/);
  } finally {
    await new Promise((r) => app.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});
