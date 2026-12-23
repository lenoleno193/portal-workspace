// 採血（設計書 4 節）：項目の一覧（最新の値と高い・低い）と、1 項目の折れ線グラフ・数値の表・意味の説明
// 高い・低いは、紙に印刷された H・L の判定（保存した judgement）だけで決める。臨床判断値は使わない
import { esc, slashDate } from './views.js';

export const NOTE = '一般的な意味です。くわしくは主治医に';

// 検査結果のある項目ごとに、いちばん新しい結果をつけて返す
export function labSummaries(db) {
  const items = db
    .prepare(
      'SELECT i.id, i.name, i.unit, i.description FROM lab_items i WHERE EXISTS (SELECT 1 FROM lab_results r WHERE r.lab_item_id = i.id) ORDER BY i.id',
    )
    .all();
  const latest = db.prepare(
    'SELECT date, value, unit, low, high, judgement FROM lab_results WHERE lab_item_id = ? ORDER BY date DESC, id DESC LIMIT 1',
  );
  return items.map((i) => ({ ...i, latest: { ...latest.get(i.id) } }));
}

export function labDetail(db, id) {
  const item = db.prepare('SELECT id, name, unit, description FROM lab_items WHERE id = ?').get(id);
  if (!item) return null;
  const results = db
    .prepare(
      'SELECT id, date, value, unit, low, high, judgement, image_id FROM lab_results WHERE lab_item_id = ? ORDER BY date, id',
    )
    .all(id);
  return { item: { ...item }, results: results.map((r) => ({ ...r })) };
}

const COLOR_OUT = '#b45309';
const COLOR_IN = '#2f6fb3';

// 基準値の帯つきの折れ線グラフ（SVG）。帯は、いちばん新しい基準値を使う
export function lineChartSvg(results, name) {
  const points = results
    .map((r) => ({ ...r, y: Number(r.value) }))
    .filter((r) => r.value !== '' && Number.isFinite(r.y));
  if (points.length === 0) return '<p class="sub">グラフにできる数値がありません。</p>';
  const ref = [...results].reverse().find((r) => r.low !== null || r.high !== null);
  const low = ref?.low ?? null;
  const high = ref?.high ?? null;
  const all = [...points.map((p) => p.y), ...[low, high].filter((v) => v !== null)];
  let min = Math.min(...all);
  let max = Math.max(...all);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.12;
  min -= pad;
  max += pad;
  const W = 640;
  const H = 260;
  const L = 52;
  const R = 16;
  const T = 24;
  const B = 44;
  const x = (i) =>
    points.length === 1 ? (L + W - R) / 2 : L + ((W - L - R) * i) / (points.length - 1);
  const y = (v) => T + ((H - T - B) * (max - v)) / (max - min);
  const fmt = (v) => String(Math.round(v * 100) / 100);
  const bandTop = high === null ? T : y(Math.min(high, max));
  const bandBottom = low === null ? H - B : y(Math.max(low, min));
  const band =
    ref && bandBottom > bandTop
      ? `<rect x="${L}" y="${bandTop.toFixed(1)}" width="${W - L - R}" height="${(bandBottom - bandTop).toFixed(1)}" fill="#e3f4ee"/>` +
        `<text x="${W - R - 4}" y="${(bandTop + 14).toFixed(1)}" text-anchor="end" font-size="12" fill="#1f7a5c">基準値の範囲</text>`
      : '';
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ');
  const dots = points
    .map((p, i) => {
      const out = p.judgement !== 'なし';
      const mark = out
        ? `<text x="${x(i).toFixed(1)}" y="${(y(p.y) - 10).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="700" fill="${COLOR_OUT}">${p.judgement === '高い' ? '高' : '低'}</text>`
        : '';
      return `<circle cx="${x(i).toFixed(1)}" cy="${y(p.y).toFixed(1)}" r="${out ? 6 : 4}" fill="${out ? COLOR_OUT : COLOR_IN}"/>${mark}`;
    })
    .join('');
  const step = Math.ceil(points.length / 6);
  const labels = points
    .map((p, i) =>
      i % step === 0 || i === points.length - 1
        ? `<text x="${x(i).toFixed(1)}" y="${H - 18}" text-anchor="middle" font-size="11" fill="#52606d">${esc(slashDate(p.date.slice(2)))}</text>`
        : '',
    )
    .join('');
  return (
    `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(name)}の移り変わりの折れ線グラフ">` +
    `<title>${esc(name)}の移り変わり</title>` +
    band +
    `<line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="#9aa5b1"/>` +
    `<line x1="${L}" y1="${T}" x2="${L}" y2="${H - B}" stroke="#9aa5b1"/>` +
    `<text x="${L - 6}" y="${y(max - pad) + 4}" text-anchor="end" font-size="11" fill="#52606d">${fmt(max - pad)}</text>` +
    `<text x="${L - 6}" y="${y(min + pad) + 4}" text-anchor="end" font-size="11" fill="#52606d">${fmt(min + pad)}</text>` +
    `<polyline points="${line}" fill="none" stroke="${COLOR_IN}" stroke-width="2.5"/>` +
    dots +
    labels +
    '</svg>'
  );
}

const range = (r) => (r.low === null && r.high === null ? '' : `${r.low ?? ''}〜${r.high ?? ''}`);

export const judgeBadge = (j) => (j === 'なし' ? '' : `<span class="badge">${esc(j)}</span>`);

export function labRoutes(ctx) {
  const withDb = (fn) => {
    const db = ctx.openDb();
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  return [
    {
      method: 'GET',
      re: /^\/labs$/,
      handler: async () =>
        withDb((db) => {
          const list = labSummaries(db);
          const rows = list
            .map(
              (i) =>
                `<a class="row card" href="/labs/${i.id}"><strong>${esc(i.name)}</strong>　${esc(i.latest.value)} ${esc(i.latest.unit)} ${judgeBadge(i.latest.judgement)}` +
                `<br><span class="sub">${esc(slashDate(i.latest.date))}</span></a>`,
            )
            .join('');
          return ctx.page(
            '/labs',
            '採血',
            rows
              ? `<div class="listhead"><span>項目</span><span>最新の値</span></div>${rows}`
              : '<div class="card"><p>まだ結果がありません</p></div>',
          );
        }),
    },
    {
      method: 'GET',
      re: /^\/labs\/(\d+)$/,
      handler: async (_req, _res, { match }) =>
        withDb((db) => {
          const d = labDetail(db, Number(match[1]));
          if (!d) return { status: 404, text: 'Not Found' };
          const rows = [...d.results]
            .reverse()
            .map(
              (r) =>
                `<tr><td>${esc(slashDate(r.date))}</td><td>${esc(r.value)} ${esc(r.unit)}</td><td>${esc(range(r))}</td><td>${judgeBadge(r.judgement)}</td>` +
                `<td>${r.image_id ? `<a href="/photos/${r.image_id}" target="_blank">元の画像</a>` : ''}</td></tr>`,
            )
            .join('');
          const body =
            '<p><a href="/labs">採血の一覧</a></p>' +
            `<div class="card">${lineChartSvg(d.results, d.item.name)}</div>` +
            '<h2>数値の表</h2><div class="card"><table class="fixhead"><tr><th>日付</th><th>数値</th><th>基準値</th><th>判定</th><th></th></tr>' +
            `${rows}</table></div>` +
            `<h2>数値の意味</h2><div class="card"><p>${esc(d.item.description || '説明はまだありません')}</p><p class="sub">${NOTE}</p></div>`;
          return ctx.page('/labs', d.item.name, body);
        }),
    },
  ];
}
