import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ModelError,
  amountSummary,
  buildTree,
  checkLink,
  createItem,
  filterTree,
  link,
  missingFunding,
  removeItem,
  reorder,
  sanitize,
  unallocated,
  unlink,
  updateItem,
  usedCategories,
} from '../model.js';

// テスト用の架空の項目。名前は「収入A」のような記号だけ
const f = (name, kind, amount, extra = {}) => ({
  name,
  kind,
  amount: String(amount),
  category: kind === 'income' ? '給料' : '',
  ...extra,
});
function add(items, input, parentId = null) {
  const r = createItem(items, input, parentId);
  return { items: r.items, id: r.item.id };
}
const names = (items, parentId = null) =>
  items.filter((i) => (i.parentId || null) === parentId).map((i) => i.name);
const throwsModel = (fn, re) =>
  assert.throws(fn, (e) => e instanceof ModelError && (!re || re.test(e.message)));

test('未割り当て：子が無ければ全体の額そのまま', () => {
  const { items, id } = add([], f('収入A', 'income', 1000));
  assert.equal(unallocated(items, id), 1000);
});

test('未割り当て：直下の子の全体の額の合計を引く。孫は数えない（何階層でも）', () => {
  let s = add([], f('収入A', 'income', 1000));
  const root = s.id;
  s = add(s.items, f('支出B', 'expense', 300), root);
  const b = s.id;
  s = add(s.items, f('支出C', 'expense', 200), root);
  s = add(s.items, f('支出D', 'expense', 100), b);
  const d = s.id;
  s = add(s.items, f('支出E', 'expense', 50), d);
  s = add(s.items, f('支出F', 'expense', 7), s.id);
  assert.equal(unallocated(s.items, root), 1000 - 300 - 200);
  assert.equal(unallocated(s.items, b), 300 - 100);
  assert.equal(unallocated(s.items, d), 100 - 50);
});

test('未割り当て：マイナスになることがある。全体の額は内訳を足しても変わらない', () => {
  let s = add([], f('収入A', 'income', 100));
  const root = s.id;
  s = add(s.items, f('支出B', 'expense', 130), root);
  assert.equal(unallocated(s.items, root), -30);
  assert.equal(s.items.find((i) => i.id === root).amount, 100);
  // 額がマイナスの項目も入れられる
  s = add(s.items, f('支出C', 'expense', -50), root);
  assert.equal(unallocated(s.items, root), 100 - 130 + 50);
});

test('額の見せ方（支出）：内訳の合計 / 全体の額と未入力。内訳が無ければ 0 と全体の額', () => {
  let s = add([], f('支出A', 'expense', 20000));
  const a = s.id;
  assert.deepEqual(amountSummary(s.items, a), {
    kind: 'expense',
    total: 20000,
    breakdown: 0,
    missing: 20000,
  });
  s = add(s.items, f('支出B', 'expense', 4000), a);
  s = add(s.items, f('支出C', 'expense', 2000), a);
  s = add(s.items, f('支出D', 'expense', 900), s.id); // 孫は数えない
  assert.deepEqual(amountSummary(s.items, a), {
    kind: 'expense',
    total: 20000,
    breakdown: 6000,
    missing: 14000,
  });
});

test('額の見せ方（収入）：支出合計は直下の子の合計、残り ＝ 収入 − 支出合計（マイナスもある）', () => {
  let s = add([], f('収入A', 'income', 500000));
  const a = s.id;
  assert.deepEqual(amountSummary(s.items, a), {
    kind: 'income',
    income: 500000,
    spent: 0,
    remaining: 500000,
  });
  s = add(s.items, f('支出B', 'expense', 420000), a);
  s = add(s.items, f('支出C', 'expense', 10), s.id); // 孫は数えない
  assert.equal(amountSummary(s.items, a).spent, 420000);
  assert.equal(amountSummary(s.items, a).remaining, 80000);
  s = add(s.items, f('支出D', 'expense', 100000), a);
  assert.equal(amountSummary(s.items, a).remaining, -20000);
});

test('入力の確認：名前なし・整数でない額・おかしな日付・種類は断る', () => {
  throwsModel(() => createItem([], f('', 'income', 1)), /名前/);
  throwsModel(() => createItem([], f('A', 'income', '1.5')), /整数/);
  throwsModel(() => createItem([], f('A', 'income', '')), /整数/);
  throwsModel(() => createItem([], f('A', 'income', 1, { date: '2026-02-30' })), /日付/);
  throwsModel(() => createItem([], f('A', 'other', 1)), /種類/);
  const ok = createItem([], f('A', 'income', 1, { date: '2026-02-28' }));
  assert.equal(ok.item.date, '2026-02-28');
});

test('内訳を追加すると支出になる。収入は親を持てない', () => {
  let s = add([], f('収入A', 'income', 100));
  const a = s.id;
  s = add(s.items, f('名前', 'income', 10), a);
  assert.equal(s.items.at(-1).kind, 'expense');
  const e = add(s.items, f('支出E', 'expense', 10));
  throwsModel(() => checkLink(e.items, a, e.id), /収入は親を持てません/);
});

test('親は 1 つだけ：すでに親があれば紐づけられない。解除のあとなら付け替えられる', () => {
  let s = add([], f('収入A', 'income', 100));
  const a = s.id;
  s = add(s.items, f('収入B', 'income', 100));
  const b = s.id;
  s = add(s.items, f('支出C', 'expense', 10));
  const c = s.id;
  let items = link(s.items, c, a);
  assert.equal(items.find((i) => i.id === c).parentId, a);
  throwsModel(() => link(items, c, b), /すでに親/);
  items = link(unlink(items, c), c, b);
  assert.equal(items.find((i) => i.id === c).parentId, b);
  throwsModel(() => unlink(unlink(items, c), c), /紐づけられていません/);
});

test('自分や自分の子孫は親にできない', () => {
  let s = add([], f('支出A', 'expense', 100));
  const a = s.id;
  s = add(s.items, f('支出B', 'expense', 10), a);
  const b = s.id;
  s = add(s.items, f('支出C', 'expense', 5), b);
  const c = s.id;
  // A は親が無いので、B・C を親にしようとすると断られる
  throwsModel(() => link(s.items, a, a), /自分自身/);
  throwsModel(() => link(s.items, a, b), /子孫/);
  throwsModel(() => link(s.items, a, c), /子孫/);
  // 別の枝の項目なら選べる
  const other = add(s.items, f('支出D', 'expense', 1000));
  assert.doesNotThrow(() => link(other.items, a, other.id));
  throwsModel(() => link(s.items, a, 'ない'), /見つかりません/);
});

test('財源の警告：親をたどった先が収入でない支出だけ', () => {
  let s = add([], f('収入A', 'income', 100));
  const income = s.id;
  s = add(s.items, f('支出B', 'expense', 50), income);
  const b = s.id;
  s = add(s.items, f('支出C', 'expense', 10), b);
  const c = s.id;
  s = add(s.items, f('支出D', 'expense', 10));
  const d = s.id;
  s = add(s.items, f('支出E', 'expense', 1), d);
  const e = s.id;
  assert.equal(missingFunding(s.items, income), false);
  assert.equal(missingFunding(s.items, b), false);
  assert.equal(missingFunding(s.items, c), false);
  assert.equal(missingFunding(s.items, d), true);
  assert.equal(missingFunding(s.items, e), true);
  // 収入に紐づけると警告が消える
  assert.equal(missingFunding(link(s.items, d, income), e), false);
});

test('削除：子ごと消える。ほかは残る', () => {
  let s = add([], f('収入A', 'income', 100));
  const a = s.id;
  s = add(s.items, f('支出B', 'expense', 10), a);
  const b = s.id;
  s = add(s.items, f('支出C', 'expense', 5), b);
  s = add(s.items, f('支出D', 'expense', 1), s.id);
  s = add(s.items, f('支出E', 'expense', 3), a);
  const items = removeItem(s.items, b);
  assert.deepEqual(
    items.map((i) => i.name),
    ['収入A', '支出E'],
  );
  throwsModel(() => removeItem(items, b), /見つかりません/);
});

test('並び替え：同じ親の中だけ。違う親・足りない・重なるのは断る', () => {
  let s = add([], f('収入A', 'income', 100));
  const a = s.id;
  s = add(s.items, f('支出B', 'expense', 1), a);
  const b = s.id;
  s = add(s.items, f('収入X', 'income', 1)); // 別の親の項目が間に入っていても影響しない
  const x = s.id;
  s = add(s.items, f('支出C', 'expense', 1), a);
  const c = s.id;
  s = add(s.items, f('支出D', 'expense', 1), a);
  const d = s.id;
  let items = reorder(s.items, a, [d, b, c]);
  assert.deepEqual(names(items, a), ['支出D', '支出B', '支出C']);
  assert.deepEqual(names(items), ['収入A', '収入X']);
  // 親が無いもの同士（一覧の木のいちばん上）も並べ替えられる
  items = reorder(items, null, [x, a]);
  assert.deepEqual(names(items), ['収入X', '収入A']);
  assert.deepEqual(names(items, a), ['支出D', '支出B', '支出C']);
  // 元は変えない
  assert.deepEqual(names(s.items, a), ['支出B', '支出C', '支出D']);
  // 違う親の項目が混ざる・足りない・重なる・知らない項目は断る
  throwsModel(() => reorder(items, a, [b, c, x]), /同じ親/);
  throwsModel(() => reorder(items, null, [x, b]), /同じ親/);
  throwsModel(() => reorder(items, a, [b, c]), /同じ親/);
  throwsModel(() => reorder(items, a, [b, b, c]), /同じ親/);
  throwsModel(() => reorder(items, a, [b, c, 'nothing']), /同じ親/);
  throwsModel(() => reorder(items, 'nothing', []), /見つかりません/);
});

test('編集：親のある項目を収入にはできない', () => {
  let s = add([], f('収入A', 'income', 100));
  const a = s.id;
  s = add(s.items, f('支出B', 'expense', 1), a);
  throwsModel(() => updateItem(s.items, s.id, f('支出B', 'income', 1)), /親/);
  const items = updateItem(s.items, s.id, f('支出B2', 'expense', 2));
  assert.equal(items.at(-1).name, '支出B2');
  assert.equal(items.at(-1).parentId, a);
});

test('読み込みの整え：壊れた親・ぐるっと回る形・読めない項目を外す', () => {
  const base = { kind: 'expense', amount: 1, date: '', category: '', memo: '' };
  const items = sanitize([
    { id: 'a', name: 'A', ...base, parentId: 'b' },
    { id: 'b', name: 'B', ...base, parentId: 'a' },
    { id: 'c', name: 'C', ...base, parentId: 'zzz' },
    { id: 'd', name: '', ...base },
    null,
  ]);
  assert.deepEqual(
    items.map((i) => i.id),
    ['a', 'b', 'c'],
  );
  assert.ok(items.some((i) => i.parentId === null && ['a', 'b'].includes(i.id)));
  assert.equal(items.find((i) => i.id === 'c').parentId, null);
  assert.deepEqual(sanitize('x'), []);
});

const mk = (id, name, parentId = null, category = '') => ({
  id,
  name,
  kind: 'expense',
  amount: 1,
  date: '',
  category,
  memo: '',
  parentId,
});

test('木の組み立て：何階層でも。親の無い支出も一番上の段', () => {
  const items = [
    mk('a', 'A'),
    mk('b', 'B', 'a'),
    mk('c', 'C', 'b'),
    mk('d', 'D', 'c'),
    mk('e', 'E'),
  ];
  const tree = buildTree(items);
  assert.deepEqual(
    tree.map((n) => n.item.id),
    ['a', 'e'],
  );
  assert.equal(tree[0].children[0].children[0].children[0].item.id, 'd');
  assert.deepEqual(buildTree([]), []);
});

test('検索でしぼる：名前か分類。親まで残る。空なら元のまま。無ければ空', () => {
  const items = [mk('a', 'A'), mk('b', 'B', 'a', '食費'), mk('c', 'C', 'b'), mk('e', 'E')];
  const tree = buildTree(items);
  const byName = filterTree(tree, 'C');
  assert.equal(byName.length, 1);
  assert.equal(byName[0].children[0].children[0].item.id, 'c');
  const byCat = filterTree(tree, '食費');
  assert.equal(byCat[0].item.id, 'a');
  assert.equal(byCat[0].children[0].item.id, 'b');
  assert.equal(byCat[0].children[0].children.length, 0);
  assert.equal(filterTree(tree, '  '), tree);
  assert.equal(filterTree(tree, undefined), tree);
  assert.deepEqual(filterTree(tree, 'zzz'), []);
});

test('分類でしぼる：親まで残る。検索の言葉と同時。空で元に戻る。無ければ空', () => {
  const items = [
    mk('a', 'A', null, '給料'),
    mk('b', 'B', 'a', '食費'),
    mk('c', 'Cカフェ', 'b', '食費'),
    mk('d', 'D', 'a', '住まい'),
    mk('e', 'E', null, '食費'),
  ];
  const tree = buildTree(items);
  const food = filterTree(tree, '', '食費');
  assert.deepEqual(
    food.map((n) => n.item.id),
    ['a', 'e'],
  );
  assert.deepEqual(
    food[0].children.map((n) => n.item.id),
    ['b'],
  );
  assert.equal(food[0].children[0].children[0].item.id, 'c');
  const both = filterTree(tree, 'カフェ', '食費');
  assert.equal(both.length, 1);
  assert.equal(both[0].children[0].children[0].item.id, 'c');
  assert.deepEqual(filterTree(tree, 'カフェ', '住まい'), []);
  assert.equal(filterTree(tree, '', ''), tree);
  assert.deepEqual(filterTree(tree, '', 'ない'), []);
});

test('分類：収入は空なら断る（空白だけも）。支出は空でもよい', () => {
  const inc = { name: '収入A', kind: 'income', amount: '1' };
  throwsModel(() => createItem([], { ...inc, category: '' }), /収入は分類を入れてください/);
  throwsModel(() => createItem([], { ...inc, category: '   ' }), /収入は分類を入れてください/);
  throwsModel(() => createItem([], inc), /収入は分類を入れてください/);
  const ex = createItem([], { name: '支出B', kind: 'expense', amount: '1' });
  assert.equal(ex.item.category, '');
  const s = add([], f('収入A', 'income', 1));
  throwsModel(() => updateItem(s.items, s.id, f('収入A', 'income', 1, { category: '' })), /分類/);
});

test('分類：前後の空白を取りのぞいて保存する', () => {
  const s = createItem([], f('収入A', 'income', 1, { category: '  ボーナス ' }));
  assert.equal(s.item.category, 'ボーナス');
});

test('分類：前からある収入の空の分類は、読み込みで消えずに残る', () => {
  const items = sanitize([
    { id: 'a', name: '収入A', kind: 'income', amount: 5, date: '', category: '', memo: '' },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].category, '');
});

test('使った分類：多い順・重なりなし・空は含めない（収入と支出を合わせる）', () => {
  const it = (category, kind = 'expense') => ({ kind, category });
  const list = usedCategories([
    it('旅行'),
    it('給料', 'income'),
    it('食費'),
    it('食費'),
    it(' 食費 '),
    it('給料', 'income'),
    it(''),
    it(undefined),
  ]);
  assert.deepEqual(list, ['食費', '給料', '旅行']);
  assert.deepEqual(usedCategories([]), []);
});
