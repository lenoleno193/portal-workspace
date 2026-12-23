// 薬（設計書 9-2）：いちばん新しいお薬リストの薬の一覧と、保存したお薬リストの再読み取り
// 薬はお薬リストの紙からだけ読む（処方箋・保険調剤明細書からは読まない）
import path from 'node:path';
import { esc, slashDate, busyLabel, BUSY_JS } from './views.js';
import { medicineKey } from './reader.js';
import { readForm } from './http-util.js';
import { PHOTO_DIR } from './db.js';
import { getOrCreateProvider, getOrCreateVisit } from './store.js';

export const PAPER_KIND = 'お薬リスト';

// 1 枚の画像の薬を入れる（名前のないものは入れない）。入れた件数を返す
// 効き目・注意事項は、全文（effect・caution）と要約（effect_summary・caution_summary）の両方を持つ
export function insertMedicines(db, { visitId, date, providerId, prescriber, imageId }, list) {
  const stmt = db.prepare(
    'INSERT INTO medicines (visit_id, date, provider_id, prescriber, name, dose, usage, days, effect, caution, effect_summary, caution_summary, effect_edited, caution_edited, image_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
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
      m.effect_summary ?? '',
      m.caution_summary ?? '',
      m.effect_edited ? 1 : 0,
      m.caution_edited ? 1 : 0,
      imageId,
    );
    n++;
  }
  return n;
}

const TEXT_FIELDS = ['effect', 'caution'];

// 再読み取りの結果 next に、前の記録 old の文を引き継ぐ（空で上書きしない・手で直した欄は守る）
export function mergeMedicineText(next, old) {
  if (!old) return next;
  const out = { ...next };
  for (const f of TEXT_FIELDS) {
    const s = `${f}_summary`;
    if (old[`${f}_edited`]) {
      out[f] = old[f];
      out[s] = old[s];
      out[`${f}_edited`] = 1;
    } else {
      out[f] = next[f] || old[f];
      // 新しい要約があればそれ。なければ、新しい全文が空か前と同じときだけ前の要約を残す
      out[s] = next[s] || (!next[f] || medicineKey(next[f]) === medicineKey(old[f]) ? old[s] : '');
    }
  }
  return out;
}

// 手で直した文を保存する。直した欄には「手で直した」印をつけ、要約は空にする（再読み取りでも上書きしない）
export function updateMedicineText(db, id, { effect, caution }) {
  const row = db.prepare('SELECT effect, caution FROM medicines WHERE id = ?').get(id);
  if (!row) return false;
  const next = { effect, caution };
  for (const f of TEXT_FIELDS) {
    if (next[f] === row[f]) continue;
    db.prepare(
      `UPDATE medicines SET ${f} = ?, ${f}_summary = '', ${f}_edited = 1 WHERE id = ?`,
    ).run(next[f], id);
  }
  return true;
}

// 空のまま残った欄（効き目・注意事項）の数
export function countEmptyFields(db, imageId) {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(effect = ''), 0) + COALESCE(SUM(caution = ''), 0) AS c FROM medicines WHERE image_id = ?`,
    )
    .get(imageId);
  return Number(r.c);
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
      'SELECT id, name, dose, usage, days, effect, caution, effect_summary, caution_summary FROM medicines WHERE image_id IS ? ORDER BY id',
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
// 同じ薬（名前で見分ける）の文は、空で上書きしない。手で直した欄は守る
// 返事：{ ok: true, count, empty（空のまま残った欄の数） } か { ok: false, error }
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
    const olds = new Map();
    for (const o of db
      .prepare('SELECT * FROM medicines WHERE image_id = ? ORDER BY id')
      .all(image.id)) {
      const key = medicineKey(o.name);
      if (!olds.has(key)) olds.set(key, { ...o });
    }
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
      (read.medicines ?? []).map((m) => mergeMedicineText(m, olds.get(medicineKey(m.name)))),
    );
    const empty = countEmptyFields(db, image.id);
    db.exec('COMMIT');
    return { ok: true, count, empty };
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
      const empty = Number(url.searchParams.get('empty')) || 0;
      return `<div class="card ok"><p>再読み取りしました：薬 ${Number(done) || 0} 件、空のまま残った欄 ${empty} 件</p></div>`;
    }
    if (url.searchParams.get('saved') !== null) {
      return '<div class="card ok"><p>保存しました</p></div>';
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
          // 要約・全文の切り替えは、ラジオボタンと CSS だけで行う（開いているすべての薬に効く）
          const both = (full, summary) =>
            `<p class="sum">${full || summary ? esc(summary || full) : '—'}</p>` +
            `<p class="full">${full ? esc(full) : '—'}</p>`;
          const list = latest
            ? '<div class="medview">' +
              '<input type="radio" class="vr" name="medview" id="view-sum" checked>' +
              '<input type="radio" class="vr" name="medview" id="view-full">' +
              '<div class="vsw"><label for="view-sum">要約</label><label for="view-full">全文</label></div>' +
              latest.items
                .map(
                  (m) =>
                    `<details class="card med"><summary><strong>${esc(m.name)}</strong>${m.dose ? `　${esc(m.dose)}` : ''}` +
                    `${m.usage ? `<br>${esc(m.usage)}` : ''}${m.days ? `　<span class="sub">${esc(m.days)}</span>` : ''}</summary>` +
                    `<div class="med-body"><h3>効き目</h3>${both(m.effect, m.effect_summary)}` +
                    `<h3>注意事項</h3>${both(m.caution, m.caution_summary)}` +
                    `<p style="margin-top:12px"><a class="btn sec" href="/medicines/${m.id}/edit">編集</a></p></div></details>`,
                )
                .join('') +
              '</div>'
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
                    `<form method="post" action="/medicines/reread/${i.id}" data-busy="読み取り中…" style="margin-top:8px"><button class="sec" type="submit">再読み取り</button> ` +
                    `<span class="busy-slot">${busyLabel('読み取り中…', true)}</span></form></div>`,
                )
                .join('')
            : '';
          return ctx.page('/medicines', '薬', notice(url) + list + info + rereads, {
            script: 'busy.js',
          });
        }),
    },
    {
      method: 'GET',
      re: /^\/busy\.js$/,
      handler: async () => ({ file: BUSY_JS, type: 'text/javascript; charset=utf-8' }),
    },
    {
      method: 'GET',
      re: /^\/medicines\/(\d+)\/edit$/,
      handler: async (_req, _res, { match }) =>
        withDb((db) => {
          const m = db
            .prepare('SELECT id, name, effect, caution FROM medicines WHERE id = ?')
            .get(Number(match[1]));
          if (!m) return { status: 404, text: 'Not Found' };
          return ctx.page(
            '/medicines',
            '薬の編集',
            `<form method="post" action="/medicines/${m.id}" class="card"><p><strong>${esc(m.name)}</strong></p>` +
              `<label for="effect">効き目（全文）</label><textarea id="effect" name="effect" rows="5">${esc(m.effect)}</textarea>` +
              `<label for="caution">注意事項（全文）</label><textarea id="caution" name="caution" rows="8">${esc(m.caution)}</textarea>` +
              `<p class="sub">直した文は、再読み取りでも上書きしません。要約は空になります。</p>` +
              `<p><button type="submit">保存</button> <a class="btn sec" href="/medicines">戻る</a></p></form>`,
          );
        }),
    },
    {
      method: 'POST',
      re: /^\/medicines\/(\d+)$/,
      handler: async (req, _res, { match }) => {
        const form = await readForm(req);
        if (!form) return { status: 413, text: 'Payload Too Large' };
        const ok = withDb((db) =>
          updateMedicineText(db, Number(match[1]), {
            effect: String(form.get('effect') ?? '')
              .trim()
              .slice(0, 5000),
            caution: String(form.get('caution') ?? '')
              .trim()
              .slice(0, 5000),
          }),
        );
        return ok ? { redirect: '/medicines?saved=1' } : { status: 404, text: 'Not Found' };
      },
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
              ? `/medicines?reread=${r.count}&empty=${r.empty}`
              : `/medicines?error=${encodeURIComponent(`再読み取りできませんでした（${r.error}）`)}`,
          };
        } finally {
          db.close();
        }
      },
    },
  ];
}
