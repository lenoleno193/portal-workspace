// 予約（設計書 3 節）：これからの予約（近い順）と、過去の予約（新しい順）。押すと元の画像
// 1 件ごとに「削除」。押すと確認の画面が出て、そこで決める（元の画像・ほかの記録は消さない）
import { esc, dateTime } from './views.js';
import { todayOf } from './http-util.js';
import { deleteAppointment } from './store.js';

const SELECT =
  'SELECT a.id, a.date, a.time, a.department, a.note, a.image_id, p.name AS provider FROM appointments a JOIN providers p ON p.id = a.provider_id';

// 今日の日付と比べて分ける（これから・過去は保存しない）。今日の予約は「これから」に入れる
export function splitAppointments(db, today) {
  return {
    upcoming: db.prepare(`${SELECT} WHERE a.date >= ? ORDER BY a.date, a.time, a.id`).all(today),
    past: db
      .prepare(`${SELECT} WHERE a.date < ? ORDER BY a.date DESC, a.time DESC, a.id DESC`)
      .all(today),
  };
}

export function appointmentCard(a) {
  const detail = [a.department, a.note].filter(Boolean).join('　');
  const main = `<strong>${esc(dateTime(a.date, a.time))}</strong>${detail ? `　${esc(detail)}` : ''}`;
  const sub = `${esc(a.provider)}${a.image_id ? '　元の画像を見る' : ''}`;
  const info = a.image_id
    ? `<a class="row" href="/photos/${a.image_id}" target="_blank">${main}<br><span class="sub">${sub}</span></a>`
    : `${main}<br><span class="sub">${sub}</span>`;
  return `<div class="card">${info}<p><a class="btn sec" href="/appointments/${a.id}/delete">削除</a></p></div>`;
}

// 保存・削除のあとに出す知らせ
function notice(url) {
  const added = url.searchParams.get('added');
  const dup = url.searchParams.get('dup');
  if (added !== null || dup !== null) {
    return `<div class="card ok"><p>予約を保存しました：新しく足した ${Number(added) || 0} 件、すでにあったので足さなかった ${Number(dup) || 0} 件</p></div>`;
  }
  return url.searchParams.get('deleted') ? '<div class="card ok"><p>削除しました</p></div>' : '';
}

export function appointmentRoutes(ctx) {
  return [
    {
      method: 'GET',
      re: /^\/appointments$/,
      handler: async (_req, _res, { url }) => {
        const db = ctx.openDb();
        let list;
        try {
          list = splitAppointments(db, todayOf(ctx.now()));
        } finally {
          db.close();
        }
        const section = (title, items) =>
          `<section class="sect"><h2>${title}</h2>${items.length ? items.map(appointmentCard).join('') : '<div class="card"><p>ありません</p></div>'}</section>`;
        const body =
          notice(url) +
          '<p><a class="btn sec" href="/manual">手入力</a></p>' +
          section('これからの予約（近い順）', list.upcoming) +
          section('過去の予約（新しい順）', list.past);
        return ctx.page('/appointments', '予約', body);
      },
    },
    {
      method: 'GET',
      re: /^\/appointments\/(\d+)\/delete$/,
      handler: async (_req, _res, { match }) => {
        const db = ctx.openDb();
        let a;
        try {
          a = db.prepare(`${SELECT} WHERE a.id = ?`).get(Number(match[1]));
        } finally {
          db.close();
        }
        if (!a) return { status: 404, text: 'Not Found' };
        const body =
          '<div class="card warn"><p>この予約を削除します。よろしいですか？（元の画像と、ほかの記録は消えません）</p></div>' +
          `<div class="card"><strong>${esc(dateTime(a.date, a.time))}</strong>${a.department ? `　${esc(a.department)}` : ''}<br><span class="sub">${esc(a.provider)}</span></div>` +
          `<form method="post" action="/appointments/${a.id}/delete"><button class="danger" type="submit">削除</button></form>` +
          '<p><a class="btn sec" href="/appointments">キャンセル</a></p>';
        return ctx.page('/appointments', '予約の削除', body);
      },
    },
    {
      method: 'POST',
      re: /^\/appointments\/(\d+)\/delete$/,
      handler: async (_req, _res, { match }) => {
        const db = ctx.openDb();
        try {
          if (!deleteAppointment(db, Number(match[1]))) return { status: 404, text: 'Not Found' };
        } finally {
          db.close();
        }
        return { redirect: '/appointments?deleted=1' };
      },
    },
  ];
}
