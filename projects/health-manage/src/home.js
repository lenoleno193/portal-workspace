// ホーム（設計書 2 節）：次の予約、画像アップロードのボタン、今年の医療費、基準値から外れた項目と意味
import { esc, yen } from './views.js';
import { todayOf } from './http-util.js';
import { splitAppointments, appointmentCard } from './appointments.js';
import { yearCosts } from './costs.js';
import { labSummaries, judgeBadge, NOTE } from './labs.js';

// 最新の結果が、紙の印で高い・低いになっている項目（両方）
export function outOfRange(db) {
  return labSummaries(db).filter((i) => i.latest.judgement !== 'なし');
}

export function homeData(db, today) {
  const { upcoming } = splitAppointments(db, today);
  return {
    next: upcoming[0] ?? null,
    costs: yearCosts(db, Number(today.slice(0, 4))),
    outs: outOfRange(db),
  };
}

export function homeRoutes(ctx) {
  return [
    {
      method: 'GET',
      re: /^\/$/,
      handler: async () => {
        const today = todayOf(ctx.now());
        const db = ctx.openDb();
        let d;
        try {
          d = homeData(db, today);
        } finally {
          db.close();
        }
        const next = d.next
          ? appointmentCard(d.next)
          : '<div class="card"><p>予約はありません</p></div>';
        const outs = d.outs.length
          ? d.outs
              .map(
                (i) =>
                  `<a class="row card warn" href="/labs/${i.id}"><strong>${esc(i.name)}</strong>　${judgeBadge(i.latest.judgement)}` +
                  `<br>${esc(i.description || '説明はまだありません')}<br><span class="sub">${NOTE}</span></a>`,
              )
              .join('')
          : '<div class="card"><p>基準値から外れた項目はありません</p></div>';
        const body =
          '<h2>次の予約</h2>' +
          next +
          '<p><a class="btn wide" href="/uploads">画像アップロード</a></p>' +
          `<h2>今年の医療費（病院＋薬局）</h2><a class="row card" href="/costs"><span class="big">今年の医療費 ${esc(yen(d.costs.total))}</span></a>` +
          '<h2>採血で基準値から外れた項目</h2>' +
          outs;
        return ctx.page('/', 'ホーム', body);
      },
    },
  ];
}
