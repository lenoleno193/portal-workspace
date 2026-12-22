// 手入力（設計書 8 節）：写真なしで予約・料金を入れる（歯医者など）
// 採血結果と薬は、紙の写真から読み取るので、手入力の入口は作らない
import { esc } from './views.js';
import { readForm, isIsoDate } from './http-util.js';
import {
  PROVIDER_KINDS,
  listProviders,
  getOrCreateProvider,
  getOrCreateVisit,
  saveAppointment,
} from './store.js';

// 出し手：既存の番号か、新しい名前。決まらなければ null
function resolveProvider(db, form) {
  const choice = form.get('provider') ?? '';
  if (choice === 'new') {
    const name = (form.get('newName') ?? '').trim().slice(0, 100);
    if (!name) return null;
    const kind = form.get('newKind');
    return getOrCreateProvider(db, name, PROVIDER_KINDS.includes(kind) ? kind : '病院');
  }
  const id = Number(choice);
  return listProviders(db).some((p) => p.id === id) ? id : null;
}

// 予約を入れる。入れたら { ok: true, result: 'added' | 'duplicate' }、足りなければ { ok: false, error }
export function addManualAppointment(db, form) {
  const date = (form.get('date') ?? '').trim();
  if (!isIsoDate(date)) return { ok: false, error: '日付を入力してください' };
  const time = (form.get('time') ?? '').trim().slice(0, 5);
  if (time && !/^\d{1,2}:\d{2}$/.test(time))
    return { ok: false, error: '時刻は 09:00 の形で入力してください' };
  const providerId = resolveProvider(db, form);
  if (providerId === null) return { ok: false, error: '出し手を選ぶか、名前を入力してください' };
  const result = saveAppointment(db, {
    visitId: getOrCreateVisit(db, date),
    date,
    time,
    providerId,
    department: (form.get('department') ?? '').trim().slice(0, 100),
    note: (form.get('note') ?? '').trim().slice(0, 200),
  });
  return { ok: true, result };
}

// 料金を入れる
export function addManualFee(db, form) {
  const date = (form.get('date') ?? '').trim();
  if (!isIsoDate(date)) return { ok: false, error: '日付を入力してください' };
  const raw = (form.get('amount') ?? '').trim();
  if (!/^\d{1,9}$/.test(raw)) return { ok: false, error: '金額は 0 以上の整数で入力してください' };
  const providerId = resolveProvider(db, form);
  if (providerId === null) return { ok: false, error: '出し手を選ぶか、名前を入力してください' };
  db.prepare('INSERT INTO fees (visit_id, date, provider_id, amount) VALUES (?, ?, ?, ?)').run(
    getOrCreateVisit(db, date),
    date,
    providerId,
    Number(raw),
  );
  return { ok: true };
}

const providerFields = (db, prefix) => {
  const opts = listProviders(db)
    .map((p) => `<option value="${p.id}">${esc(p.name)}（${esc(p.kind)}）</option>`)
    .join('');
  return (
    `<label for="${prefix}-provider">出し手</label>` +
    `<select id="${prefix}-provider" name="provider">${opts}<option value="new">新しい出し手</option></select>` +
    `<label for="${prefix}-newName">新しい出し手の名前</label><input type="text" id="${prefix}-newName" name="newName">` +
    `<label for="${prefix}-newKind">新しい出し手の種類</label><select id="${prefix}-newKind" name="newKind">${PROVIDER_KINDS.map((k) => `<option>${esc(k)}</option>`).join('')}</select>`
  );
};

export function manualRoutes(ctx) {
  const withDb = (fn) => {
    const db = ctx.openDb();
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const render = (error = '') =>
    withDb((db) => {
      const body =
        (error ? `<div class="card warn"><p>${esc(error)}</p></div>` : '') +
        '<p class="sub">写真がなくても入力できます。採血結果と薬は、画像アップロードから読み取ります。</p>' +
        `<form method="post" action="/manual/appointment" class="card"><h2>予約</h2>` +
        `<label for="a-date">日付</label><input type="date" id="a-date" name="date" required>` +
        `<label for="a-time">時刻</label><input type="text" id="a-time" name="time" placeholder="09:00">` +
        `<label for="a-dept">診療科</label><input type="text" id="a-dept" name="department">` +
        `<label for="a-note">内容</label><input type="text" id="a-note" name="note">` +
        `${providerFields(db, 'a')}<p><button type="submit">追加</button></p></form>` +
        `<form method="post" action="/manual/fee" class="card"><h2>料金</h2>` +
        `<label for="f-date">日付</label><input type="date" id="f-date" name="date" required>` +
        `<label for="f-amount">金額（円）</label><input type="number" id="f-amount" name="amount" min="0" step="1" required>` +
        `${providerFields(db, 'f')}<p><button type="submit">追加</button></p></form>`;
      return ctx.page(null, '手入力', body);
    });
  const submit = (add, back) => async (req) => {
    const form = await readForm(req);
    if (!form) return { status: 413, text: 'Payload Too Large' };
    const r = withDb((db) => add(db, form));
    if (!r.ok) return { ...render(r.error), status: 400 };
    const to = typeof back === 'function' ? back(form) : back;
    return { redirect: r.result ? `${to}?${r.result === 'added' ? 'added=1' : 'dup=1'}` : to };
  };
  return [
    { method: 'GET', re: /^\/manual$/, handler: async () => render() },
    {
      method: 'POST',
      re: /^\/manual\/appointment$/,
      handler: submit(addManualAppointment, '/appointments'),
    },
    {
      method: 'POST',
      re: /^\/manual\/fee$/,
      handler: submit(addManualFee, (form) => `/costs?year=${form.get('date').slice(0, 4)}`),
    },
  ];
}
