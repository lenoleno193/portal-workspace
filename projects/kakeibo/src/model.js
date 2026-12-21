// 項目の計算と決まり（画面や保存に依存しない部分）
// 項目：{ id, name, kind('income'|'expense'), amount(整数), date, category, memo, parentId }
// 並び順は、配列の中の順番（同じ親の中では、配列で先にあるものが上）
import { randomUUID } from 'node:crypto';

export const KINDS = ['income', 'expense'];
export const MAX_ITEMS = 5000;
const MAX_ABS = 999999999999;

export class ModelError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const text = (v) => (typeof v === 'string' ? v.trim() : '');

// 入力（フォームの値）を確かめて、項目の中身（id と親を除く）にする
// strict が false のときは、収入の分類が空でも通す（前からある保存ずみのデータを読むため）
export function parseFields(input, strict = true) {
  const name = text(input.name);
  if (!name) throw new ModelError('名前を入れてください');
  if (name.length > 100) throw new ModelError('名前は 100 文字までです');
  const kind = text(input.kind);
  if (!KINDS.includes(kind)) throw new ModelError('種類は収入か支出から選んでください');
  const rawAmount = text(input.amount);
  if (!/^-?\d{1,12}$/.test(rawAmount)) {
    throw new ModelError('全体の額は、円の整数で入れてください');
  }
  const amount = Number(rawAmount);
  if (Math.abs(amount) > MAX_ABS) throw new ModelError('全体の額が大きすぎます');
  const date = text(input.date);
  if (date) {
    const d = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(d.getTime())) {
      throw new ModelError('日付は年-月-日の形で入れてください');
    }
    if (d.toISOString().slice(0, 10) !== date) throw new ModelError('日付が正しくありません');
  }
  const category = text(input.category);
  if (category.length > 50) throw new ModelError('分類は 50 文字までです');
  if (strict && kind === 'income' && !category) {
    throw new ModelError('収入は分類を入れてください');
  }
  const memo = text(input.memo);
  if (memo.length > 1000) throw new ModelError('メモは 1000 文字までです');
  return { name, kind, amount, date, category, memo };
}

// 前に使った分類（収入・支出を合わせて、使った数が多い順。同じ数なら先に出てきた順。重なりなし）
export function usedCategories(items) {
  const count = new Map();
  for (const it of items) {
    const c = typeof it.category === 'string' ? it.category.trim() : '';
    if (c) count.set(c, (count.get(c) ?? 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
}

// 分類が未設定の収入（前からあるデータの目印用）
export const categoryMissing = (it) => it.kind === 'income' && !it.category;

export const findItem = (items, id) => items.find((it) => it.id === id);
export const childrenOf = (items, id) => items.filter((it) => it.parentId === id);
export const rootsOf = (items) => items.filter((it) => !it.parentId);

function mustFind(items, id) {
  const it = findItem(items, id);
  if (!it) throw new ModelError('項目が見つかりません', 404);
  return it;
}

// id の子孫（子、孫…）の id を集める
export function descendantIds(items, id) {
  const out = new Set();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    for (const c of childrenOf(items, cur)) {
      if (!out.has(c.id)) {
        out.add(c.id);
        stack.push(c.id);
      }
    }
  }
  return out;
}

// 木の組み立て：親が無い項目がいちばん上の段。何階層でも [{ item, children: [...] }] の形にする
export function buildTree(items) {
  const seen = new Set();
  const make = (item) => {
    seen.add(item.id);
    const children = childrenOf(items, item.id)
      .filter((c) => !seen.has(c.id))
      .map(make);
    return { item, children };
  };
  return rootsOf(items).map(make);
}

// 検索でしぼる：名前か分類に言葉を含む項目と、その親までを残す。言葉が空なら元のまま
// 分類（category）も渡せる。言葉と分類の両方に当てはまる項目だけを残す
export function filterTree(nodes, query, category = '') {
  const q = typeof query === 'string' ? query.trim() : '';
  const c = typeof category === 'string' ? category.trim() : '';
  if (!q && !c) return nodes;
  const hit = (it) =>
    (!q || it.name.includes(q) || (it.category || '').includes(q)) &&
    (!c || (it.category || '').trim() === c);
  const walk = (list) =>
    list.flatMap((n) => {
      const children = walk(n.children);
      return hit(n.item) || children.length ? [{ item: n.item, children }] : [];
    });
  return walk(nodes);
}

// 未割り当て ＝ 全体の額 − 直下の子の全体の額の合計（マイナスもある）
export function unallocated(items, id) {
  const it = mustFind(items, id);
  return it.amount - childrenOf(items, id).reduce((sum, c) => sum + c.amount, 0);
}

// 額の見せ方に使う数字。支出：全体の額・内訳の合計・未入力の額。収入：収入・支出合計・残り（マイナスもある）
export function amountSummary(items, id) {
  const it = mustFind(items, id);
  const sub = childrenOf(items, id).reduce((sum, c) => sum + c.amount, 0);
  if (it.kind === 'income') {
    return { kind: 'income', income: it.amount, spent: sub, remaining: it.amount - sub };
  }
  return { kind: 'expense', total: it.amount, breakdown: sub, missing: it.amount - sub };
}

// 親をたどった先（いちばん上）が収入でない支出は、財源が未設定
export function missingFunding(items, id) {
  let cur = mustFind(items, id);
  if (cur.kind === 'income') return false;
  const seen = new Set();
  while (cur.parentId && !seen.has(cur.id)) {
    seen.add(cur.id);
    const parent = findItem(items, cur.parentId);
    if (!parent) break;
    cur = parent;
  }
  return cur.kind !== 'income';
}

// 紐づけてよいかを確かめる。だめなら理由つきで ModelError
export function checkLink(items, id, parentId) {
  const child = mustFind(items, id);
  const parent = findItem(items, parentId);
  if (!parent) throw new ModelError('親にする項目が見つかりません', 404);
  if (child.kind === 'income') throw new ModelError('収入は親を持てません');
  if (child.parentId) {
    throw new ModelError('すでに親があります。先に紐づけ解除をしてください', 409);
  }
  if (parent.id === child.id) throw new ModelError('自分自身は親にできません');
  if (descendantIds(items, child.id).has(parent.id)) {
    throw new ModelError('自分の子孫は親にできません');
  }
}

// 親の額を超える操作の決まり。親が支出のときだけ断る（収入は超えても入れられる）
const fmt = (n) => String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const sumAmount = (list) => list.reduce((sum, c) => sum + c.amount, 0);

// 子の全体の額 amount を親 parent の下に入れてよいか。others は、すでに親の下にいる子（入れる子を除く）
function checkRoom(parent, others, amount, raising = true) {
  if (parent.kind !== 'expense' || !raising) return;
  const room = parent.amount - sumAmount(others);
  if (amount > room) {
    const rest = fmt(Math.max(room, 0));
    throw new ModelError(
      `${parent.name}の額 ${fmt(parent.amount)} 円を超えます（あと ${rest} 円まで）`,
    );
  }
}

// 紐づけの相手に選べる項目（画面の選択肢用）
export function linkCandidates(items, id) {
  return items.filter((p) => {
    try {
      checkLink(items, id, p.id);
      return true;
    } catch {
      return false;
    }
  });
}

// 以下は、新しい配列を返す（元は変えない）

// parentId を渡すと、その下への「内訳を追加」。内訳は支出だけ
export function createItem(items, input, parentId = null, personId = null) {
  if (items.length >= MAX_ITEMS) throw new ModelError('項目が多すぎます');
  const fields = parseFields(parentId ? { ...input, kind: 'expense' } : input);
  if (parentId) {
    mustFind(items, parentId);
  }
  if (parentId) {
    checkRoom(findItem(items, parentId), childrenOf(items, parentId), fields.amount);
  }
  const item = { id: randomUUID(), ...fields, parentId: parentId || null, personId };
  return { items: [...items, item], item };
}

export function updateItem(items, id, input) {
  const cur = mustFind(items, id);
  const fields = parseFields(input);
  if (fields.kind === 'income' && cur.parentId) {
    throw new ModelError('収入は親を持てません。先に紐づけ解除をしてください', 409);
  }
  // 子の額を上げる：親が支出なら、ほかの子との合計が親の額に収まること（上げないなら通す）
  const parent = cur.parentId ? findItem(items, cur.parentId) : null;
  if (parent) {
    const others = childrenOf(items, parent.id).filter((c) => c.id !== id);
    checkRoom(parent, others, fields.amount, fields.amount > cur.amount);
  }
  // 親の額を下げる：支出なら、子の合計より小さくできない（下げないなら通す）
  if (fields.kind === 'expense' && fields.amount < cur.amount) {
    const total = sumAmount(childrenOf(items, id));
    if (fields.amount < total) {
      throw new ModelError(
        `${fields.name}の額 ${fmt(fields.amount)} 円は、内訳の合計 ${fmt(total)} 円より小さくできません（${fmt(total)} 円以上にしてください）`,
      );
    }
  }
  return items.map((it) => (it.id === id ? { ...it, ...fields } : it));
}

export function link(items, id, parentId) {
  checkLink(items, id, parentId);
  checkRoom(findItem(items, parentId), childrenOf(items, parentId), findItem(items, id).amount);
  return items.map((it) => (it.id === id ? { ...it, parentId } : it));
}

export function unlink(items, id) {
  const it = mustFind(items, id);
  if (!it.parentId) throw new ModelError('紐づけられていません', 409);
  return items.map((x) => (x.id === id ? { ...x, parentId: null } : x));
}

// 子ごと消す
export function removeItem(items, id) {
  mustFind(items, id);
  const gone = descendantIds(items, id);
  gone.add(id);
  return items.filter((it) => !gone.has(it.id));
}

// 並び替え：parentId（無ければ null）の直下の子を、ids の順に並べ直す。
// ids は、その親の子ぜんぶを 1 回ずつ含むこと（違う親の項目や、足りない・重なる項目は断る）
export function reorder(items, parentId, ids) {
  const pid = parentId || null;
  if (pid) mustFind(items, pid);
  const sibs = items.filter((x) => (x.parentId || null) === pid);
  const list = Array.isArray(ids) ? ids : [];
  const same =
    list.length === sibs.length &&
    new Set(list).size === list.length &&
    list.every((id) => sibs.some((x) => x.id === id));
  if (!same) throw new ModelError('同じ親の中の並びではありません');
  const order = list.map((id) => sibs.find((x) => x.id === id));
  let i = 0;
  return items.map((x) => ((x.parentId || null) === pid ? order[i++] : x));
}

// 保存ファイルから読んだ中身を整える（壊れた親の指定や、ぐるっと回る形を外す）
export function sanitize(raw) {
  if (!Array.isArray(raw)) return [];
  const items = [];
  for (const r of raw) {
    if (!r || typeof r.id !== 'string' || items.some((x) => x.id === r.id)) continue;
    try {
      const f = parseFields({ ...r, amount: String(r.amount) }, false);
      items.push({
        id: r.id,
        ...f,
        parentId: typeof r.parentId === 'string' ? r.parentId : null,
        personId: typeof r.personId === 'string' ? r.personId : null,
      });
    } catch {
      // 読めない項目は飛ばす
    }
  }
  const ids = new Set(items.map((x) => x.id));
  for (const it of items) {
    const parent = items.find((x) => x.id === it.parentId);
    // 人をまたぐ親は外す
    if (!ids.has(it.parentId) || it.kind === 'income' || !parent || parent.personId !== it.personId)
      it.parentId = null;
  }
  for (const it of items) {
    const seen = new Set([it.id]);
    let cur = it;
    while (cur.parentId) {
      if (seen.has(cur.parentId)) {
        it.parentId = null;
        break;
      }
      seen.add(cur.parentId);
      cur = findItem(items, cur.parentId);
    }
  }
  return items;
}

// ---- 人（名前だけ。並びは作った順）----
export const MAX_PEOPLE = 50;
export const LEGACY_PERSON_NAME = 'わが家';

export function parsePersonName(input) {
  const name = text(input?.name);
  if (!name) throw new ModelError('名前を入れてください');
  if (name.length > 30) throw new ModelError('名前は 30 文字までです');
  return name;
}

export const findPerson = (people, id) => people.find((p) => p.id === id);
export const itemsOfPerson = (items, personId) => items.filter((it) => it.personId === personId);

export function createPerson(people, input) {
  if (people.length >= MAX_PEOPLE) throw new ModelError('人が多すぎます');
  const person = { id: randomUUID(), name: parsePersonName(input) };
  return { people: [...people, person], person };
}

export function renamePerson(people, id, input) {
  if (!findPerson(people, id)) throw new ModelError('見つかりません', 404);
  const name = parsePersonName(input);
  return people.map((p) => (p.id === id ? { ...p, name } : p));
}

// 人を消す：その人の項目もすべて消す。項目がある人は、名前を入れ直して合っているときだけ
export function removePerson(state, id, confirmName = '') {
  const person = findPerson(state.people, id);
  if (!person) throw new ModelError('見つかりません', 404);
  const count = itemsOfPerson(state.items, id).length;
  if (count > 0 && text(confirmName) !== person.name) {
    throw new ModelError('名前が合いません。消す人の名前をそのまま入れてください');
  }
  return {
    people: state.people.filter((p) => p.id !== id),
    items: state.items.filter((it) => it.personId !== id),
  };
}

// 保存ファイルの人の一覧を整える（重なりと読めないものを外す）
export function sanitizePeople(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw) {
    if (!r || typeof r.id !== 'string' || out.some((p) => p.id === r.id)) continue;
    try {
      out.push({ id: r.id, name: parsePersonName(r) });
    } catch {
      // 読めない人は飛ばす
    }
  }
  return out;
}
