// 予約（設計書 3 節）：これからの予約（近い順）と、過去の予約（新しい順）。押すと元の画像
import { esc, dateTime } from './views.js';
import { todayOf } from './http-util.js';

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
  const inner =
    `<strong>${esc(dateTime(a.date, a.time))}</strong>${detail ? `　${esc(detail)}` : ''}` +
    `<br><span class="sub">${esc(a.provider)}${a.image_id ? '　元の画像を見る' : ''}</span>`;
  return a.image_id
    ? `<a class="row card" href="/photos/${a.image_id}" target="_blank">${inner}</a>`
    : `<div class="card">${inner}</div>`;
}

export function appointmentRoutes(ctx) {
  return [
    {
      method: 'GET',
      re: /^\/appointments$/,
      handler: async () => {
        const db = ctx.openDb();
        let list;
        try {
          list = splitAppointments(db, todayOf(ctx.now()));
        } finally {
          db.close();
        }
        const section = (title, items) =>
          `<h2>${title}</h2>${items.length ? items.map(appointmentCard).join('') : '<div class="card"><p>ありません</p></div>'}`;
        const body =
          '<p><a class="btn sec" href="/manual">手入力</a></p>' +
          section('これからの予約（近い順）', list.upcoming) +
          section('過去の予約（新しい順）', list.past);
        return ctx.page('/appointments', '予約', body);
      },
    },
  ];
}
