// 薬（設計書 9-2）：いちばん新しいお薬リストの薬の一覧と、保存したお薬リストの再読み取り
// 薬はお薬リストの紙からだけ読む（処方箋・保険調剤明細書からは読まない）
import path from 'node:path';
import { esc, slashDate } from './views.js';
import { PHOTO_DIR } from './db.js';
import { getOrCreateProvider, getOrCreateVisit } from './store.js';

export const PAPER_KIND = 'お薬リスト';

// 1 枚の画像の薬を入れる（名前のないものは入れない）。入れた件数を返す
export function insertMedicines(db, { visitId, date, providerId, prescriber, imageId }, list) {
  const stmt = db.prepare(
    'INSERT INTO medicines (visit_id, date, provider_id, prescriber, name, dose, usage, days, effect, caution, image_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  let n = 0;
  for (const m of list) {
    if (!m.name) continue;
    stmt.run(
      visitId,
      date,
      providerId,
      prescriber ?? '',
      m.name,
      m.dose ?? '',
      m.usage ?? '',
      m.days ?? '',
      m.effect ?? '',
      m.caution ?? '',
      imageId,
    );
    n++;
  }
  return n;
}

// いちばん新しいお薬リスト（紙の日付が新しく、同じ日なら後から保存したもの）。なければ null
export function latestMedicineList(db) {
  const head = db
    .prepare(
      `SELECT m.image_id, m.date, m.prescriber, p.name AS provider
         FROM medicines m JOIN providers p ON p.id = m.provider_id
        ORDER BY m.date DESC, m.image_id DESC, m.id DESC LIMIT 1`,
    )
    .get();
  if (!head) return null;
  const items = db
    .prepare(
      'SELECT id, name, dose, usage, days, effect, caution FROM medicines WHERE image_id IS ? ORDER BY id',
    )
    .all(head.image_id)
    .map((r) => ({ ...r }));
  return { ...head, items };
}

// 保存したお薬リストの画像（新しい順）。再読み取りの対象
export function listMedicineImages(db) {
  return db
    .prepare(
      `SELECT i.id, i.paper_date AS date, p.name AS provider,
              (SELECT COUNT(*) FROM medicines m WHERE m.image_id = i.id) AS count
         FROM images i JOIN templates t ON t.id = i.template_id JOIN providers p ON p.id = t.provider_id
        WHERE t.paper_kind = ? ORDER BY i.paper_date DESC, i.id DESC`,
    )
    .all(PAPER_KIND)
    .map((r) => ({ ...r }));
}

// 保存したお薬リストの画像を読み直して、その画像の薬を入れ替える。読めなければ今の薬は変えない
// 返事：{ ok: true, count } か { ok: false, error }
export async function rereadMedicineImage(db, dataDir, imageId, readImage) {
  const image = db
    .prepare(
      `SELECT i.id, i.file, i.paper_date, t.provider_id FROM images i
         JOIN templates t ON t.id = i.template_id WHERE i.id = ? AND t.paper_kind = ?`,
    )
    .get(imageId, PAPER_KIND);
  if (!image) return { ok: false, error: 'お薬リストの画像が見つかりません' };
  let read;
  try {
    read = await readImage(path.join(dataDir, PHOTO_DIR, image.file));
  } catch (err) {
    read = { ok: false, error: String(err?.message ?? err) };
  }
  if (!read?.ok) return { ok: false, error: read?.error || '読み取れませんでした' };
  if (read.kind !== PAPER_KIND) return { ok: false, error: 'お薬リストとして読み取れませんでした' };
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM medicines WHERE image_id = ?').run(image.id);
    const providerId = read.provider?.name
      ? getOrCreateProvider(db, read.provider.name, read.provider.kind || '薬局')
      : image.provider_id;
    const count = insertMedicines(
      db,
      {
        visitId: getOrCreateVisit(db, image.paper_date),
        date: image.paper_date,
        providerId,
        prescriber: read.prescriber,
        imageId: image.id,
      },
      read.medicines ?? [],
    );
    db.exec('COMMIT');
    return { ok: true, count };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function medicineRoutes(ctx) {
  const withDb = (fn) => {
    const db = ctx.openDb();
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const notice = (url) => {
    const done = url.searchParams.get('reread');
    if (done !== null) {
      return `<div class="card ok"><p>再読み取りしました：薬 ${Number(done) || 0} 件</p></div>`;
    }
    const err = url.searchParams.get('error');
    return err ? `<div class="card warn"><p>${esc(err.slice(0, 200))}</p></div>` : '';
  };
  return [
    {
      method: 'GET',
      re: /^\/medicines$/,
      handler: async (_req, _res, { url }) =>
        withDb((db) => {
          const latest = latestMedicineList(db);
          const list = latest
            ? latest.items
                .map(
                  (m) =>
                    `<details class="card med"><summary><strong>${esc(m.name)}</strong>${m.dose ? `　${esc(m.dose)}` : ''}` +
                    `${m.usage ? `<br>${esc(m.usage)}` : ''}${m.days ? `　<span class="sub">${esc(m.days)}</span>` : ''}</summary>` +
                    `<div class="med-body"><h3>効き目</h3><p>${m.effect ? esc(m.effect) : '—'}</p>` +
                    `<h3>注意事項</h3><p>${m.caution ? esc(m.caution) : '—'}</p></div></details>`,
                )
                .join('')
            : '<div class="card"><p>まだ薬がありません</p></div>';
          const info = latest
            ? `<h2>お薬リスト</h2><div class="card"><table>` +
              `<tr><th>日付</th><td>${esc(slashDate(latest.date))}</td></tr>` +
              `<tr><th>薬局</th><td>${esc(latest.provider)}</td></tr>` +
              `<tr><th>処方元</th><td>${esc(latest.prescriber || '—')}</td></tr></table>` +
              `${latest.image_id ? `<p><a class="btn sec" href="/photos/${latest.image_id}" target="_blank">元の画像</a></p>` : ''}</div>`
            : '';
          const images = listMedicineImages(db);
          const rereads = images.length
            ? '<h2>保存したお薬リスト</h2>' +
              images
                .map(
                  (i) =>
                    `<div class="card">${esc(slashDate(i.date))}　${esc(i.provider)}　<span class="sub">薬 ${i.count} 件</span>` +
                    `<form method="post" action="/medicines/reread/${i.id}" style="margin-top:8px"><button class="sec" type="submit">再読み取り</button></form></div>`,
                )
                .join('')
            : '';
          return ctx.page('/medicines', '薬', notice(url) + list + info + rereads);
        }),
    },
    {
      method: 'POST',
      re: /^\/medicines\/reread\/(\d+)$/,
      handler: async (_req, _res, { match }) => {
        const db = ctx.openDb();
        try {
          const r = await rereadMedicineImage(db, ctx.dataDir, Number(match[1]), ctx.readImage);
          return {
            redirect: r.ok
              ? `/medicines?reread=${r.count}`
              : `/medicines?error=${encodeURIComponent(`再読み取りできませんでした（${r.error}）`)}`,
          };
        } finally {
          db.close();
        }
      },
    },
  ];
}
