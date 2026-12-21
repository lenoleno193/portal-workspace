// 画像アップロードの確認・保存（設計書 5・6 節）
// 読み取り結果を元の画像と見比べ、直して保存する。日付は必須（読めなければ手入力）
import { renameSync } from 'node:fs';
import path from 'node:path';
import { esc, slashDate } from './views.js';
import { readForm, isIsoDate } from './http-util.js';
import { KINDS, JUDGEMENTS } from './reader.js';
import { PHOTO_DIR } from './db.js';
import {
  listPending,
  loadPending,
  savePending,
  deletePending,
  isPendingId,
  movePendingImage,
  pendingImagePath,
} from './pending.js';
import {
  PROVIDER_KINDS,
  findTemplate,
  getOrCreateVisit,
  hasField,
  normalizeName,
} from './store.js';

const num = (v) => {
  const s = String(v ?? '')
    .trim()
    .replace(/,/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

// フォームの内容を読み取り結果の形にそろえる（直した内容を、そのまま保存前の記録にも戻す）
export function parseReviewForm(form, read) {
  const kind = KINDS.includes(form.get('kind')) ? form.get('kind') : read.kind;
  const providerKind = form.get('providerKind');
  const rows = (names) => {
    const cols = names.map((n) => form.getAll(n));
    return cols[0].map((_, i) => cols.map((c) => c[i] ?? ''));
  };
  return {
    kind,
    date: String(form.get('date') ?? '').trim(),
    provider: {
      name: String(form.get('providerName') ?? '')
        .trim()
        .slice(0, 100),
      kind: PROVIDER_KINDS.includes(providerKind) ? providerKind : (read.provider?.kind ?? '病院'),
    },
    appointments: rows(['a_date', 'a_time', 'a_dept', 'a_note']).map(
      ([date, time, department, note]) => ({
        date: date.trim(),
        time: time.trim(),
        department: department.trim().slice(0, 100),
        note: note.trim().slice(0, 200),
      }),
    ),
    fee: num(form.get('fee')),
    // 採血の数値は、採血結果の紙からだけ読む
    items:
      kind === '採血結果'
        ? rows(['i_name', 'i_value', 'i_unit', 'i_low', 'i_high', 'i_judge']).map(
            ([name, value, unit, low, high, judge]) => ({
              name: name.trim(),
              value: value.trim(),
              unit: unit.trim(),
              low: num(low),
              high: num(high),
              judgement: JUDGEMENTS.includes(judge) ? judge : 'なし',
            }),
          )
        : [],
  };
}

// 同じテンプレート・同じ日付の画像がすでにあるか
export function findDuplicate(db, templateId, date) {
  return (
    db
      .prepare('SELECT id FROM images WHERE template_id = ? AND paper_date = ? LIMIT 1')
      .get(templateId, date) ?? null
  );
}

// 保存する。画像を写真のフォルダへ移し、通院（同じ日付）にまとめて、予約・料金・検査結果を入れる
// 失敗したら何も残さず、画像も元の場所へ戻す
export function saveReviewed(db, dataDir, rec, input, template) {
  const photo = movePendingImage(dataDir, rec, PHOTO_DIR);
  const photoPath = path.join(dataDir, PHOTO_DIR, photo);
  db.exec('BEGIN');
  try {
    const imageId = Number(
      db
        .prepare(
          'INSERT INTO images (file, uploaded_at, template_id, paper_date) VALUES (?, ?, ?, ?)',
        )
        .run(photo, rec.uploadedAt, template.id, input.date).lastInsertRowid,
    );
    const visitId = getOrCreateVisit(db, input.date);
    const saved = { appointments: 0, fee: 0, labs: 0, skipped: 0 };

    if (input.kind === '予約票' && hasField(template, 'appointment_date')) {
      const keepDept = hasField(template, 'department');
      const keepNote = hasField(template, 'note');
      for (const a of input.appointments) {
        if (!isIsoDate(a.date)) continue;
        db.prepare(
          'INSERT INTO appointments (visit_id, date, time, provider_id, department, note, image_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).run(
          visitId,
          a.date,
          a.time,
          template.providerId,
          keepDept ? a.department : '',
          keepNote ? a.note : '',
          imageId,
        );
        saved.appointments++;
      }
    }
    if (
      (input.kind === '予約票' || input.kind === '領収書') &&
      hasField(template, 'fee') &&
      Number.isInteger(input.fee) &&
      input.fee >= 0
    ) {
      db.prepare(
        'INSERT INTO fees (visit_id, date, provider_id, amount, image_id) VALUES (?, ?, ?, ?, ?)',
      ).run(visitId, input.date, template.providerId, input.fee, imageId);
      saved.fee = 1;
    }
    if (input.kind === '採血結果') {
      for (const item of input.items) {
        const key = normalizeName(item.name);
        const field = template.fields.find(
          (f) => f.column === 'lab_item' && normalizeName(f.name) === key,
        );
        if (!field?.labItemId || item.value === '') {
          saved.skipped++;
          continue;
        }
        db.prepare(
          'INSERT INTO lab_results (visit_id, date, lab_item_id, value, unit, low, high, judgement, image_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(
          visitId,
          input.date,
          field.labItemId,
          item.value,
          item.unit,
          item.low,
          item.high,
          item.judgement,
          imageId,
        );
        saved.labs++;
      }
    }
    db.exec('COMMIT');
    return { imageId, ...saved };
  } catch (err) {
    db.exec('ROLLBACK');
    renameSync(photoPath, pendingImagePath(dataDir, rec));
    throw err;
  }
}

// ---- 画面 ----

const selectOptions = (list, selected) =>
  list
    .map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(v)}</option>`)
    .join('');

function readSummary(rec) {
  if (rec.error) return `読み取れませんでした（${esc(rec.error)}）`;
  const r = rec.read;
  if (!r) return '読み取り中';
  return `${esc(r.kind)}${r.date ? `　${esc(slashDate(r.date))}` : '　日付なし'}${
    r.provider?.name ? `　${esc(r.provider.name)}` : ''
  }`;
}

function appointmentRows(read) {
  const list = [...(read.appointments ?? []), { date: '', time: '', department: '', note: '' }];
  return list
    .map(
      (a) =>
        `<tr><td><input type="date" name="a_date" value="${esc(a.date)}" aria-label="予約日"></td>` +
        `<td><input type="text" name="a_time" value="${esc(a.time)}" size="5" aria-label="時刻"></td>` +
        `<td><input type="text" name="a_dept" value="${esc(a.department)}" aria-label="診療科"></td>` +
        `<td><input type="text" name="a_note" value="${esc(a.note)}" aria-label="内容"></td></tr>`,
    )
    .join('');
}

function itemRows(read) {
  return (read.items ?? [])
    .map(
      (i) =>
        `<tr><td><input type="text" name="i_name" value="${esc(i.name)}" aria-label="項目"></td>` +
        `<td><input type="text" name="i_value" value="${esc(i.value)}" size="6" aria-label="値"></td>` +
        `<td><input type="text" name="i_unit" value="${esc(i.unit)}" size="6" aria-label="単位"></td>` +
        `<td><input type="text" name="i_low" value="${esc(i.low ?? '')}" size="5" aria-label="基準値の下限"></td>` +
        `<td><input type="text" name="i_high" value="${esc(i.high ?? '')}" size="5" aria-label="基準値の上限"></td>` +
        `<td><select name="i_judge" aria-label="判定">${selectOptions(JUDGEMENTS, i.judgement)}</select></td></tr>`,
    )
    .join('');
}

export function reviewRoutes(ctx) {
  const page = (heading, body, extra) => ctx.page('/uploads', heading, body, extra);
  const notFound = () => ({ status: 404, text: 'Not Found' });
  const withDb = (fn) => {
    const db = ctx.openDb();
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const load = (id) => (isPendingId(id) ? loadPending(ctx.dataDir, id) : null);

  // 確認の画面。error は保存できなかった理由
  function reviewPage(db, rec, error = '', force = false) {
    const r = rec.read;
    const template = r.provider?.name ? findTemplate(db, r.provider.name, r.kind) : null;
    const dup = template && isIsoDate(r.date) ? findDuplicate(db, template.id, r.date) : null;
    const notices = [];
    if (error) notices.push(`<div class="card warn"><p>${esc(error)}</p></div>`);
    if (!template) {
      notices.push(
        '<div class="card warn"><p>登録のない紙です。テンプレート登録に進みます。</p>' +
          `<a class="btn" href="/templates/new/${rec.id}">テンプレート登録</a></div>`,
      );
    }
    if (!isIsoDate(r.date)) {
      notices.push(
        '<div class="card warn"><p>日付が読み取れませんでした。元の画像を見て入力してください。</p></div>',
      );
    }
    if (dup) {
      notices.push(
        '<div class="card warn"><p>同じテンプレート・同じ日付の画像が、すでに保存されています（二重登録）。</p>' +
          `<label style="display:inline;color:inherit"><input type="checkbox" name="force" value="1"${force ? ' checked' : ''}> それでも保存</label></div>`,
      );
    }
    const showAppt = r.kind === '予約票';
    const showFee = r.kind === '予約票' || r.kind === '領収書';
    const body =
      `<p class="sub">${readSummary(rec)}</p>` +
      `<div class="card"><p class="sub">元の画像（読み取り結果と見比べてください）</p>` +
      `<a href="/pending/${rec.id}/photo" target="_blank"><img class="photo" src="/pending/${rec.id}/photo" alt="元の画像"></a></div>` +
      `<form method="post" action="/uploads/${rec.id}/save">` +
      notices.join('') +
      `<div class="card"><label for="kind">紙の種類</label><select id="kind" name="kind">${selectOptions(KINDS, r.kind)}</select>` +
      `<label for="pn">出し手の名前</label><input type="text" id="pn" name="providerName" value="${esc(r.provider?.name ?? '')}">` +
      `<label for="pk">出し手の種類</label><select id="pk" name="providerKind">${selectOptions(PROVIDER_KINDS, r.provider?.kind ?? '病院')}</select>` +
      `<label for="date">日付（必須）</label><input type="date" id="date" name="date" value="${esc(r.date ?? '')}" required></div>` +
      (showAppt
        ? `<div class="card"><h2>予約</h2><table><tr><th>日</th><th>時刻</th><th>診療科</th><th>内容</th></tr>${appointmentRows(r)}</table></div>`
        : '') +
      (showFee
        ? `<div class="card"><label for="fee">料金（円）</label><input type="number" id="fee" name="fee" min="0" step="1" value="${esc(r.fee ?? '')}"></div>`
        : '') +
      (r.kind === '採血結果'
        ? `<div class="card"><h2>検査結果</h2><table><tr><th>項目</th><th>値</th><th>単位</th><th>下限</th><th>上限</th><th>判定</th></tr>${itemRows(r)}</table>` +
          '<p class="sub">高い・低いは、紙に印刷された H・L の印のとおりです。</p></div>'
        : '') +
      `<button type="submit">保存</button> </form>` +
      `<form method="post" action="/uploads/${rec.id}/delete" style="margin-top:12px"><button class="danger" type="submit">削除</button></form>`;
    return page('確認', body);
  }

  return [
    {
      method: 'GET',
      re: /^\/uploads$/,
      handler: async (_req, _res, { url }) => {
        const saved = url.searchParams.get('saved');
        const list = listPending(ctx.dataDir, 'upload');
        const rows = list
          .map(
            (rec) =>
              `<a class="row card" href="/uploads/${rec.id}"><strong>${esc(rec.originalName || rec.file)}</strong><br><span class="sub">${readSummary(rec)}</span></a>`,
          )
          .join('');
        const body =
          (saved ? '<div class="card ok"><p>保存しました</p></div>' : '') +
          `<div class="card"><h2>画像アップロード</h2>` +
          `<p class="sub">何枚でも選べます。順に読み取り、1 枚ずつ確認して保存します。</p>` +
          `<form id="upload-form" data-purpose="upload"><input type="file" accept="image/*" multiple required> ` +
          `<button type="submit">アップロード</button></form><ul id="upload-status"></ul></div>` +
          `<h2>確認待ち</h2>${rows || '<div class="card"><p>ありません</p></div>'}`;
        return page('画像アップロード', body, { script: 'upload.js' });
      },
    },
    {
      method: 'GET',
      re: /^\/uploads\/([a-f0-9]{16})$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec) return notFound();
        if (rec.error || !rec.read) {
          return page(
            '確認',
            `<div class="card warn"><p>${readSummary(rec)}</p></div>` +
              `<form method="post" action="/uploads/${rec.id}/delete"><button class="danger" type="submit">削除</button></form>`,
          );
        }
        return withDb((db) => reviewPage(db, rec));
      },
    },
    {
      method: 'POST',
      re: /^\/uploads\/([a-f0-9]{16})\/delete$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec) return notFound();
        deletePending(ctx.dataDir, rec);
        return { redirect: '/uploads' };
      },
    },
    {
      method: 'POST',
      re: /^\/uploads\/([a-f0-9]{16})\/save$/,
      handler: async (req, _res, { match }) => {
        const rec = load(match[1]);
        const form = await readForm(req);
        if (!rec?.read || !form) return notFound();
        // 直した内容を、まず記録に戻す（登録のない紙でテンプレート登録に進んでも消えない）
        Object.assign(rec.read, parseReviewForm(form, rec.read));
        savePending(ctx.dataDir, rec);
        const force = form.get('force') === '1';
        return withDb((db) => {
          const r = rec.read;
          if (!isIsoDate(r.date)) {
            return {
              ...reviewPage(db, rec, '日付を入力してください（必須です）。', force),
              status: 400,
            };
          }
          const template = r.provider.name ? findTemplate(db, r.provider.name, r.kind) : null;
          if (!template) return { redirect: `/uploads/${rec.id}` };
          if (findDuplicate(db, template.id, r.date) && !force) {
            return {
              ...reviewPage(
                db,
                rec,
                '二重登録かもしれません。よければ「それでも保存」を選んでください。',
              ),
              status: 409,
            };
          }
          saveReviewed(db, ctx.dataDir, rec, r, template);
          // 保存が済んだので記録を消す（画像は写真のフォルダへ移っている）
          deletePending(ctx.dataDir, rec);
          const next = listPending(ctx.dataDir, 'upload').find((p) => p.read);
          return { redirect: next ? `/uploads/${next.id}` : '/uploads?saved=1' };
        });
      },
    },
  ];
}
