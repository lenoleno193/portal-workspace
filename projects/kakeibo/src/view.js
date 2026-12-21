// 画面（HTML）を作る。値が無いときは何も出さない（null や undefined を文字にしない）
import {
  amountSummary,
  buildTree,
  childrenOf,
  filterTree,
  findItem,
  linkCandidates,
  missingFunding,
  categoryMissing,
  usedCategories,
} from './model.js';

// 値が無い（null・undefined）ときは空の文字にして、危ない文字を無害にする
export const esc = (s) =>
  (s === null || s === undefined ? '' : String(s)).replace(
    /[&<>"']/g,
    (c) => `&#${c.charCodeAt(0)};`,
  );

export const yen = (n) =>
  `${n < 0 ? '-' : ''}${String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;

const KIND_LABEL = { income: '収入', expense: '支出' };
const WARN = '財源が未設定です';
const noCategory = (it) =>
  categoryMissing(it) ? '<div><span class="warn">分類が未設定です</span></div>' : '';

const STYLE = `
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif; line-height: 1.7; color: #2f3a33; background: #f7f3e8; font-size: 16px; }
main { max-width: 720px; margin: 0 auto; padding: 24px 18px 56px; }
h1 { font-size: 1.4rem; margin: 8px 0; }
h2 { font-size: 1.1rem; margin: 20px 0 8px; }
.sub { color: #52606d; font-size: 0.9rem; margin: 0 0 8px; }
.card { background: #fff; border: 1px solid #d9d3bf; border-radius: 10px; padding: 12px 14px; margin: 10px 0; }
.big { background: #fbf0c8; border: 2px solid #8a6a12; border-radius: 12px; padding: 14px; margin: 12px 0; text-align: center; }
.big .label { font-size: 0.95rem; color: #52606d; }
.big .value { font-size: 2.2rem; font-weight: 700; font-variant-numeric: tabular-nums; }
.big .note { font-size: 1rem; color: #8a6a12; font-weight: 700; }
.amounts { display: flex; flex-wrap: wrap; gap: 8px; margin: 6px 0; }
.amounts > div { flex: 1 1 140px; min-width: 0; }
.amounts.trio { flex-wrap: wrap; gap: 4px 6px; }
.amounts.trio > div { flex: 1 1 0; min-width: 0; text-align: center; }
.amounts.trio .label { font-size: 0.75rem; }
.amounts.trio .value { font-size: clamp(0.8rem, 4.2vw, 1.5rem); white-space: nowrap; }
.amounts.trio.large .value { font-size: clamp(0.85rem, 4.6vw, 2rem); }
.amounts.trio .income { color: #2f6b45; }
.amounts.trio .spent { color: #a14b4b; }
.amounts.trio .remain { color: #2f5f8f; }
.amounts.trio .over { flex: 0 0 100%; text-align: center; color: #2f5f8f; }
.amounts .label { font-size: 0.85rem; color: #52606d; }
.amounts .value { font-size: 1.5rem; font-weight: 700; font-variant-numeric: tabular-nums; }
.amounts.large .value { font-size: 2rem; }
.amounts .over { flex-basis: 100%; color: #8a6a12; font-weight: 700; }
.amounts .detail { font-size: 0.85rem; color: #52606d; font-variant-numeric: tabular-nums; }
.num { font-variant-numeric: tabular-nums; font-weight: 700; }
.warn { display: inline-block; background: #fbf0c8; color: #8a6a12; border: 1px solid #8a6a12; border-radius: 99px; padding: 0 10px; font-size: 0.85rem; }
.tag { display: inline-block; font-size: 0.8rem; padding: 0 8px; border-radius: 99px; color: #fff; background: #7a8f7f; margin-right: 6px; }
.tag.income { background: #5f7f6a; }
.row { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
a.btn, button { display: inline-block; min-height: 44px; padding: 8px 16px; font-size: 1rem; border: 1px solid #5f7f6a; border-radius: 8px; background: #fff; color: #5f7f6a; text-decoration: none; cursor: pointer; font-family: inherit; }
button.main, a.btn.main { background: #5f7f6a; color: #fff; }
button.danger { border-color: #9b2c2c; color: #9b2c2c; }
form { margin: 0; }
.cover { text-align: center; padding-top: 24px; }
/* 画像に差し替えるときは、background-image を指定する */
.illust { aspect-ratio: 3 / 2; width: 100%; border: 2px dashed #9db0a2; border-radius: 16px; background: #fbf0c8 center / cover no-repeat; }
.cover h1 { font-size: 2rem; margin: 24px 0 8px; }
.cover .row { justify-content: center; margin-top: 24px; }
.menu { display: grid; gap: 14px; margin-top: 24px; }
.menu a.btn { text-align: center; padding: 16px; font-size: 1.1rem; }
label { display: block; margin: 12px 0 4px; font-weight: 700; }
input, select, textarea { width: 100%; min-height: 44px; padding: 8px; font-size: 1rem; border: 1px solid #9aa5b1; border-radius: 8px; font-family: inherit; background: #fff; }
.err { background: #fbf0c8; border: 1px solid #8a6a12; border-radius: 8px; padding: 8px 12px; margin: 10px 0; }
ul.tree { list-style: none; margin: 0; padding-left: 0; }
ul.tree ul { list-style: none; padding-left: 14px; margin: 0; border-left: 3px solid #d9d3bf; }
li.node { margin: 8px 0; }
summary.node-box { cursor: pointer; }
.search { margin: 8px 0 12px; }
.cats { display: flex; gap: 8px; overflow-x: auto; padding: 2px 0 8px; margin: 0 0 8px; -webkit-overflow-scrolling: touch; }
.cats a.chip { flex: none; display: inline-flex; align-items: center; min-height: 40px; padding: 4px 14px; border: 1px solid #5f7f6a; border-radius: 99px; background: #fff; color: #5f7f6a; text-decoration: none; font-size: 0.95rem; white-space: nowrap; }
.cats a.chip.on { background: #5f7f6a; color: #fff; }
.grip { flex: none; display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; font-size: 1.4rem; color: #5f7f6a; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
.line { display: flex; align-items: center; gap: 8px; }
.line > .body { flex: 1; min-width: 0; }
li.node.dragging { opacity: 0.6; }
li.node.dragging .grip { cursor: grabbing; }
.node-box { background: #fff; border: 1px solid #d9d3bf; border-radius: 10px; padding: 8px 12px; }
.node-box .row { margin: 4px 0 0; }
.node-box a.btn, .node-box button { min-height: 40px; padding: 4px 12px; font-size: 0.9rem; }
`;

function layout(title, body) {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${STYLE}</style>
<script src="/client.js" defer></script>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

// 上の行：アプリ名（メニューへ）と、いま見ている人（人を選ぶ画面へ）
const header = (title, person) => {
  if (!title) return '';
  const who = person ? `　／　<a class="who" href="/people">いま：${esc(person.name)}</a>` : '';
  return `<p class="sub"><a href="/menu">${esc(title)}</a>${who}</p>`;
};
const errBox = (msg) => (msg ? `<div class="err" role="alert">${esc(msg)}</div>` : '');
const post = (action, label, cls = '', extra = '') =>
  `<form method="post" action="${esc(action)}">${extra}<button class="${cls}">${esc(label)}</button></form>`;
const tag = (it) => `<span class="tag ${esc(it.kind)}">${esc(KIND_LABEL[it.kind])}</span>`;

// 額の見せ方。支出：全体の額を大きく、下に内訳を小さく。収入：収入・支出合計・残りを横に並べて大きく
const overText = (n) => `収入より ${yen(-n)}円多く出ています`;

export function amountBlock(items, id, large = false) {
  const m = amountSummary(items, id);
  const size = large ? ' large' : '';
  if (m.kind === 'expense') {
    return `<div class="amounts${size}"><div><div class="value">${esc(yen(m.total))}円</div>
<div class="detail">内訳 ${esc(yen(m.breakdown))} / ${esc(yen(m.total))}（未入力 ${esc(yen(m.missing))}）</div></div></div>`;
  }
  const cell = (label, n, cls) =>
    `<div class="${cls}"><div class="label">${label}</div><div class="value">${esc(yen(n))}円</div></div>`;
  const over = m.remaining < 0 ? `<div class="over">${esc(overText(m.remaining))}</div>` : '';
  return `<div class="amounts trio${size}">${cell('収入', m.income, 'income')}${cell('支出合計', m.spent, 'spent')}${cell('残り', m.remaining, 'remain')}${over}</div>`;
}

const grip = '<span class="grip" role="button" aria-label="並び替え" title="並び替え">≡</span>';

// 一覧の 1 項目：三角の印でたたむ・開く。項目の名前を押すと、その項目の画面へ。右の ≡ で並び替え
function listNode(items, n, depth, open) {
  const it = n.item;
  const head = `<div class="line"><div class="body"><div>${tag(it)}<a href="/items/${esc(it.id)}"><strong>${esc(it.name)}</strong></a>${it.category ? ` <span class="sub">${esc(it.category)}</span>` : ''}</div>
${amountBlock(items, it.id)}
${missingFunding(items, it.id) ? `<div><span class="warn">${WARN}</span></div>` : ''}${noCategory(it)}</div>${grip}</div>`;
  const li = `<li class="node" data-id="${esc(it.id)}">`;
  if (!n.children.length) return `${li}<div class="node-box leaf">${head}</div></li>`;
  const kids = n.children.map((k) => listNode(items, k, depth + 1, open)).join('');
  const attr = open || depth === 0 ? ' open' : '';
  return `${li}<details${attr}><summary class="node-box">${head}</summary><ul class="tree" data-parent="${esc(it.id)}">${kids}</ul></details></li>`;
}

// 一覧の木の部分（検索のたびに、この部分だけを差し替える）
export function listTree(items, query = '', category = '') {
  const q = typeof query === 'string' ? query.trim() : '';
  const c = typeof category === 'string' ? category.trim() : '';
  const nodes = filterTree(buildTree(items), q, c);
  if (nodes.length) {
    // しぼり込み中は一部しか見えないので、並び替えはしない（data-parent を付けない）
    const searching = Boolean(q || c);
    const attr = searching ? '' : ' data-parent=""';
    return `<ul class="tree"${attr}>${nodes.map((n) => listNode(items, n, 0, searching)).join('')}</ul>`;
  }
  if (q || c) return '<div class="card sub">見つかりませんでした</div>';
  return '<div class="card sub">まだ項目がありません。「新規作成」から始められます。</div>';
}

// 一覧：上に検索の欄。全部の項目を親子の木で出す。検索中は、当てはまる項目と親までを開いて出す
// partial のときは木の部分だけ返す（検索の入力のたびに、画面を読み直さずに差し替える）
// 分類のボタン：先頭は「すべて」。押している分類をもう一度押すと元に戻る
export function categoryButtons(items, query = '', category = '') {
  const c = typeof category === 'string' ? category.trim() : '';
  const q = typeof query === 'string' ? query.trim() : '';
  const href = (cat) => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (cat) p.set('c', cat);
    const s = p.toString();
    return `/list${s ? `?${s}` : ''}`;
  };
  const chip = (cat) => {
    const on = cat === c;
    return `<a class="chip${on ? ' on' : ''}" href="${esc(href(on ? '' : cat))}" data-c="${esc(cat)}"${on ? ' aria-pressed="true"' : ''}>${esc(cat)}</a>`;
  };
  const all = `<a class="chip${c ? '' : ' on'}" href="${esc(href(''))}" data-c="">すべて</a>`;
  return `<div class="cats" id="cats">${all}${usedCategories(items).map(chip).join('')}</div>`;
}

export function listPage({
  title,
  person,
  items,
  query = '',
  category = '',
  error,
  partial = false,
}) {
  if (partial) return listTree(items, query, category);
  const q = typeof query === 'string' ? query.trim() : '';
  const c = typeof category === 'string' ? category.trim() : '';
  return layout(
    `一覧 - ${title}`,
    `${header(title, person)}<h1>一覧</h1>
${errBox(error)}
<form method="get" action="/list" class="search" role="search">
<label for="q">検索</label>
<input id="q" name="q" type="search" maxlength="100" value="${esc(q)}" placeholder="名前か分類" autocomplete="off">
${c ? `<input type="hidden" name="c" value="${esc(c)}">` : ''}</form>
${categoryButtons(items, q, c)}
<div class="row"><a class="btn main" href="/new">新規作成</a></div>
<div id="tree">${listTree(items, q, c)}</div>`,
  );
}

function fieldsForm(action, v, { kindFixed, submit, cancel, categories }) {
  const kindField = kindFixed
    ? `<input type="hidden" name="kind" value="expense">`
    : `<label for="kind">種類</label>
<select id="kind" name="kind">
<option value="income"${v.kind === 'income' ? ' selected' : ''}>収入</option>
<option value="expense"${v.kind === 'expense' ? ' selected' : ''}>支出</option>
</select>`;
  return `<form method="post" action="${esc(action)}" class="card">
<label for="name">名前</label>
<input id="name" name="name" required maxlength="100" value="${esc(v.name)}">
${kindField}
<label for="amount">全体の額（円）</label>
<input id="amount" name="amount" type="number" inputmode="numeric" step="1" required value="${esc(v.amount)}">
<label for="date">日付（任意）</label>
<input id="date" name="date" type="date" value="${esc(v.date)}">
<label for="category">分類（収入は必ず・支出は任意）</label>
<input id="category" name="category" maxlength="50" list="categories" autocomplete="off" placeholder="選ぶか、新しく入力" value="${esc(v.category)}">
<datalist id="categories">${categories.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>
<div id="category-error" class="warn" role="alert" hidden>収入は分類を入れてください</div>
<label for="memo">メモ（任意）</label>
<textarea id="memo" name="memo" rows="3" maxlength="1000">${esc(v.memo)}</textarea>
<div class="row"><button class="main">${esc(submit)}</button><a class="btn" href="${esc(cancel)}">戻る</a></div>
</form>`;
}

// 新規作成・編集・内訳を追加の入力画面
export function formPage({
  title,
  person,
  heading,
  action,
  values = {},
  kindFixed,
  submit,
  cancel,
  error,
  categories = [],
}) {
  return layout(
    `${heading} - ${title}`,
    `${header(title, person)}<h1>${esc(heading)}</h1>
${errBox(error)}
${fieldsForm(action, { kind: 'expense', ...values }, { kindFixed, submit, cancel, categories })}`,
  );
}

function node(items, it) {
  const kids = childrenOf(items, it.id);
  return `<li class="node" data-id="${esc(it.id)}"><div class="node-box">
<div class="line"><div class="body"><div>${tag(it)}<a href="/items/${esc(it.id)}"><strong>${esc(it.name)}</strong></a></div>
${amountBlock(items, it.id)}
<div class="sub">${it.category ? `分類：${esc(it.category)}` : ''}${it.date ? `　日付：${esc(it.date)}` : ''}</div>
${it.memo ? `<div class="sub">${esc(it.memo)}</div>` : ''}${noCategory(it)}</div>${grip}</div>
<div class="row">
<a class="btn" href="/items/${esc(it.id)}/edit">編集</a>
<a class="btn" href="/items/${esc(it.id)}/child">内訳を追加</a>
${post(`/items/${it.id}/unlink`, '紐づけ解除')}
<a class="btn danger" href="/items/${esc(it.id)}/delete">削除</a>
</div>
</div>${kids.length ? `<ul class="tree" data-parent="${esc(it.id)}">${kids.map((k) => node(items, k)).join('')}</ul>` : ''}</li>`;
}

// 開いた画面：見出し、未割り当て、子の木
export function itemPage({ title, person, items, id, error }) {
  const it = findItem(items, id);
  const kids = childrenOf(items, id);
  const back = it.parentId ? `/items/${it.parentId}` : '/list';
  const parent = it.parentId ? findItem(items, it.parentId) : null;
  const tree = kids.length
    ? `<ul class="tree" data-parent="${esc(id)}">${kids.map((k) => node(items, k)).join('')}</ul>`
    : '<div class="card sub">内訳はまだありません。</div>';
  return layout(
    `${it.name} - ${title}`,
    `${header(title, person)}<div class="row"><a class="btn" href="${esc(back)}">戻る</a></div>
<h1>${tag(it)}${esc(it.name)}</h1>
<div class="sub">${it.category ? `　分類：${esc(it.category)}` : ''}${it.date ? `　日付：${esc(it.date)}` : ''}${parent ? `　親：<a href="/items/${esc(parent.id)}">${esc(parent.name)}</a>` : ''}</div>
${it.memo ? `<div class="sub">${esc(it.memo)}</div>` : ''}
${missingFunding(items, id) ? `<div><span class="warn">${WARN}</span></div>` : ''}
${noCategory(it)}
${errBox(error)}
<div class="big">${amountBlock(items, id, true)}</div>
<div class="row">
<a class="btn" href="/items/${esc(id)}/edit">編集</a>
<a class="btn main" href="/items/${esc(id)}/child">内訳を追加</a>
${it.kind === 'expense' && !it.parentId ? `<a class="btn" href="/items/${esc(id)}/link">紐づけ</a>` : ''}
${it.parentId ? post(`/items/${id}/unlink`, '紐づけ解除') : ''}
<a class="btn danger" href="/items/${esc(id)}/delete">削除</a>
</div>
<h2>内訳</h2>
${tree}`,
  );
}

// 紐づけ：親にする項目を選ぶ
export function linkPage({ title, person, items, id, error }) {
  const it = findItem(items, id);
  const options = linkCandidates(items, id)
    .map((p) => `<option value="${esc(p.id)}">${esc(KIND_LABEL[p.kind])}：${esc(p.name)}</option>`)
    .join('');
  const body = options
    ? `<form method="post" action="/items/${esc(id)}/link" class="card">
<label for="parentId">親にする項目</label>
<select id="parentId" name="parentId">${options}</select>
<div class="row"><button class="main">紐づけ</button><a class="btn" href="/items/${esc(id)}">戻る</a></div>
</form>`
    : `<div class="card sub">紐づけられる項目がありません。</div><div class="row"><a class="btn" href="/items/${esc(id)}">戻る</a></div>`;
  return layout(
    `紐づけ - ${title}`,
    `${header(title, person)}<h1>${esc(it.name)}の紐づけ</h1>${errBox(error)}${body}`,
  );
}

// 削除の確認（画面の中で出す。ブラウザの確認の窓は使わない）
export function deletePage({ title, person, items, id }) {
  const it = findItem(items, id);
  const count = items.length - removedCount(items, id);
  return layout(
    `削除 - ${title}`,
    `${header(title, person)}<h1>${esc(it.name)}を削除します</h1>
<div class="card">
<p>この項目と、その下の内訳（${esc(count - 1)} 件）をまとめて削除します。元には戻せません。</p>
<div class="row">${post(`/items/${id}/delete`, '削除', 'danger')}<a class="btn" href="/items/${esc(id)}">戻る</a></div>
</div>`,
  );
}

function removedCount(items, id) {
  const stack = [id];
  let n = 0;
  while (stack.length) {
    const cur = stack.pop();
    n++;
    for (const c of childrenOf(items, cur)) stack.push(c.id);
  }
  return items.length - n;
}

export const messagePage = (title, msg, back = '/list', person = null) =>
  layout(
    title,
    `${header(title, person)}<h1>${esc(msg)}</h1><div class="row"><a class="btn" href="${esc(back)}">戻る</a></div>`,
  );

// 最終更新日（データを最後に保存した日）。日時が無い・読めないときは空の文字
export function formatSavedDate(iso) {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

// 表紙：イラストの枠（横長 3:2）・タイトル・最終更新日・はじめる
export function coverPage({ title, savedAt }) {
  const date = formatSavedDate(savedAt);
  const name = title || '家計簿';
  return layout(
    name,
    `<div class="cover">
<div class="illust" role="img" aria-label="イラストの場所"></div>
<h1>${esc(name)}</h1>
<p class="sub">最終更新日：${date ? esc(date) : 'まだありません'}</p>
<div class="row"><a class="btn main" href="/people">はじめる</a></div>
</div>`,
  );
}

// メニュー：新規作成・一覧・履歴・検索
export function menuPage({ title, person }) {
  return layout(
    `メニュー - ${title}`,
    `${header(title, person)}<h1>${esc(title)}</h1>
<nav class="menu">
<a class="btn main" href="/new">新規作成</a>
<a class="btn" href="/list">一覧</a>
<a class="btn" href="/history">履歴</a>
</nav>`,
  );
}

// 人を選ぶ画面：人の名前（押すとその人のメニューへ）・編集・削除、人を追加
export function peoplePage({ title, people, counts = {}, error }) {
  const rows = people
    .map(
      (p) => `<li class="card person">
<form method="post" action="/people/${esc(p.id)}/select"><button class="main">${esc(p.name)}</button></form>
<div class="sub">項目 ${esc(counts[p.id] ?? 0)} 件</div>
<div class="row"><a class="btn" href="/people/${esc(p.id)}/edit">編集</a><a class="btn danger" href="/people/${esc(p.id)}/delete">削除</a></div>
</li>`,
    )
    .join('');
  const list = people.length
    ? `<ul class="tree">${rows}</ul>`
    : '<div class="card sub">まだ誰もいません。「人を追加」から始められます。</div>';
  return layout(
    `人を選ぶ - ${title}`,
    `${header(title)}<h1>人を選ぶ</h1>${errBox(error)}${list}
<div class="row"><a class="btn main" href="/people/new">人を追加</a><a class="btn" href="/">戻る</a></div>`,
  );
}

// 人の追加・名前の変更
export function personFormPage({ title, heading, action, name = '', submit, error }) {
  return layout(
    `${heading} - ${title}`,
    `${header(title)}<h1>${esc(heading)}</h1>${errBox(error)}
<form method="post" action="${esc(action)}" class="card">
<label for="name">名前</label>
<input id="name" name="name" required maxlength="30" value="${esc(name)}">
<div class="row"><button class="main">${esc(submit)}</button><a class="btn" href="/people">戻る</a></div>
</form>`,
  );
}

// 人の削除の確認：消える項目の数を出す。項目がある人は、名前を入れ直してもらう
export function personDeletePage({ title, person, count, error }) {
  const confirm = count
    ? `<label for="confirm">確認のため、名前「${esc(person.name)}」を入れてください</label>
<input id="confirm" name="confirm" autocomplete="off" required>`
    : '';
  return layout(
    `削除 - ${title}`,
    `${header(title)}<h1>${esc(person.name)}を削除します</h1>${errBox(error)}
<form method="post" action="/people/${esc(person.id)}/delete" class="card">
<p>この人と、その人の項目（${esc(count)} 件）をまとめて削除します。元には戻せません。</p>
${confirm}
<div class="row"><button class="danger">削除</button><a class="btn" href="/people">戻る</a></div>
</form>`,
  );
}
