// 医療費（設計書 5 節）：1 月〜12 月の合計（病院・薬局の内訳）と、通院ごとの一覧
import { esc, slashDate, yen } from './views.js';
import { todayOf } from './http-util.js';

// 薬局は「薬局」、それ以外（病院・歯科など）は「病院」の内訳に入れる
const groupOf = (kind) => (kind === '薬局' ? 'pharmacy' : 'hospital');

// その年（1 月〜12 月）の料金から、合計・内訳・通院ごとの一覧を出す（合計は保存しない）
export function yearCosts(db, year) {
  const rows = db
    .prepare(
      'SELECT f.id, f.date, f.amount, f.image_id, p.name AS provider, p.kind FROM fees f JOIN providers p ON p.id = f.provider_id WHERE f.date >= ? AND f.date <= ? ORDER BY f.date DESC, f.id',
    )
    .all(`${year}-01-01`, `${year}-12-31`);
  const result = { year, total: 0, hospital: 0, pharmacy: 0, visits: [] };
  const byDate = new Map();
  for (const r of rows) {
    const g = groupOf(r.kind);
    result.total += r.amount;
    result[g] += r.amount;
    if (!byDate.has(r.date)) {
      const v = { date: r.date, total: 0, hospital: 0, pharmacy: 0, fees: [] };
      byDate.set(r.date, v);
      result.visits.push(v);
    }
    const v = byDate.get(r.date);
    v.total += r.amount;
    v[g] += r.amount;
    v.fees.push({ provider: r.provider, amount: r.amount, imageId: r.image_id });
  }
  return result;
}

const parseYear = (s, fallback) => {
  const y = /^\d{4}$/.test(String(s ?? '')) ? Number(s) : fallback;
  return y >= 1900 && y <= 2200 ? y : fallback;
};

function visitCard(v) {
  const links = v.fees
    .map((f) =>
      f.imageId
        ? `<a href="/photos/${f.imageId}" target="_blank">${esc(f.provider)} ${esc(yen(f.amount))}（元の画像）</a>`
        : `${esc(f.provider)} ${esc(yen(f.amount))}`,
    )
    .join('<br>');
  return (
    `<div class="card"><strong>${esc(slashDate(v.date.slice(5)))}　合計 ${esc(yen(v.total))}</strong>` +
    `<br><span class="sub">病院 ${esc(yen(v.hospital))} ／ 薬局 ${esc(yen(v.pharmacy))}</span>` +
    `<br>${links}</div>`
  );
}

export function costRoutes(ctx) {
  return [
    {
      method: 'GET',
      re: /^\/costs$/,
      handler: async (_req, _res, { url }) => {
        const thisYear = Number(todayOf(ctx.now()).slice(0, 4));
        const year = parseYear(url.searchParams.get('year'), thisYear);
        const db = ctx.openDb();
        let c;
        try {
          c = yearCosts(db, year);
        } finally {
          db.close();
        }
        const next =
          year < thisYear
            ? `<a href="/costs?year=${year + 1}" aria-label="次の年">${year + 1} ▶</a>`
            : '<span class="sub">▶</span>';
        const body =
          '<div class="stick">' +
          `<p class="tabs"><a href="/costs?year=${year - 1}" aria-label="前の年">◀ ${year - 1}</a>` +
          `　<strong>${year} 年</strong>　${next}</p>` +
          `<div class="card ok"><p class="big">合計 ${esc(yen(c.total))}</p>` +
          `<p class="sub">病院 ${esc(yen(c.hospital))} ／ 薬局 ${esc(yen(c.pharmacy))}</p></div></div>` +
          '<p><a class="btn sec" href="/manual">手入力</a></p>' +
          '<h2>通院ごと</h2>' +
          (c.visits.length
            ? c.visits.map(visitCard).join('')
            : '<div class="card"><p>ありません</p></div>');
        return ctx.page('/costs', '医療費', body);
      },
    },
  ];
}
