// 画像アップロードの確認・保存（設計書 5・6 節）
// 読み取り結果を元の画像と見比べ、直して保存する。日付は必須（読めなければ手入力）
import { renameSync } from 'node:fs';
import path from 'node:path';
import { esc, slashDate, busyLabel } from './views.js';
import { photoViewer } from './photoview.js';
import { uploadPicker } from './uploads.js';
import { pendingStatus } from './queue.js';
import { readForm, isIsoDate } from './http-util.js';
import { KINDS, JUDGEMENTS, normalizeRotate } from './reader.js';
import { PHOTO_DIR } from './db.js';
import { insertMedicines } from './medicines.js';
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
  saveAppointment,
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
    // 薬は、お薬リストの紙からだけ読む
    prescriber: String(form.get('prescriber') ?? '')
      .trim()
      .slice(0, 100),
    medicines:
      kind === 'お薬リスト'
        ? rows([
            'm_name',
            'm_dose',
            'm_usage',
            'm_days',
            'm_effect',
            'm_caution',
            'm_effect_s',
            'm_caution_s',
          ])
            .map(([name, dose, usage, days, effect, caution, effectS, cautionS], i) => {
              const was = read.medicines?.[i];
              const full = (v) => v.trim().slice(0, 5000);
              // 全文を直したときは、古い要約は残さない（全文にないことを書かないため）
              return {
                name: name.trim().slice(0, 100),
                dose: dose.trim().slice(0, 100),
                usage: usage.trim().slice(0, 100),
                days: days.trim().slice(0, 50),
                effect: full(effect),
                caution: full(caution),
                effect_summary:
                  full(effect) === (was?.effect ?? '') ? effectS.trim().slice(0, 1000) : '',
                caution_summary:
                  full(caution) === (was?.caution ?? '') ? cautionS.trim().slice(0, 1000) : '',
              };
            })
            .filter((m) => m.name)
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

// 採血の項目を、保存するものと、保存しないもの（理由つき）に分ける
export function planLabs(template, items) {
  const keep = [];
  const skipped = [];
  for (const item of items) {
    const key = normalizeName(item.name);
    const field = template.fields.find(
      (f) => f.column === 'lab_item' && normalizeName(f.name) === key,
    );
    if (!field?.labItemId) {
      skipped.push({ name: item.name, reason: 'テンプレートに項目がありません' });
    } else if (item.value === '') {
      skipped.push({ name: item.name, reason: '値が空です' });
    } else {
      keep.push({ item, field });
    }
  }
  return { keep, skipped };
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
          'INSERT INTO images (file, uploaded_at, template_id, paper_date, rotate) VALUES (?, ?, ?, ?, ?)',
        )
        .run(photo, rec.uploadedAt, template.id, input.date, normalizeRotate(rec.read?.rotate))
        .lastInsertRowid,
    );
    const visitId = getOrCreateVisit(db, input.date);
    const saved = { appointments: 0, duplicates: 0, fee: 0, labs: 0, medicines: 0, skipped: [] };
    if (input.kind === 'お薬リスト') {
      saved.medicines = insertMedicines(
        db,
        {
          visitId,
          date: input.date,
          providerId: template.providerId,
          prescriber: input.prescriber,
          imageId,
        },
        input.medicines ?? [],
      );
    }

    if (input.kind === '予約票' && hasField(template, 'appointment_date')) {
      const keepDept = hasField(template, 'department');
      const keepNote = hasField(template, 'note');
      for (const a of input.appointments) {
        if (!isIsoDate(a.date)) continue;
        const result = saveAppointment(db, {
          visitId,
          date: a.date,
          time: a.time,
          providerId: template.providerId,
          department: keepDept ? a.department : '',
          note: keepNote ? a.note : '',
          imageId,
        });
        if (result === 'added') saved.appointments++;
        else saved.duplicates++;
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
      const plan = planLabs(template, input.items);
      saved.skipped = plan.skipped;
      for (const { item, field } of plan.keep) {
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

function readSummary(rec, currentId = null) {
  if (rec.error) return `読み取れませんでした（${esc(rec.error)}）`;
  const r = rec.read;
  if (!r) return rec.id === currentId ? '読み取り中' : '待ち';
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

function medicineRows(read) {
  const blank = { name: '', dose: '', usage: '', days: '', effect: '', caution: '' };
  return [...(read.medicines ?? []), blank]
    .map(
      (m) =>
        `<tr><td><input type="text" name="m_name" value="${esc(m.name)}" aria-label="薬の名前"></td>` +
        `<td><input type="text" name="m_dose" value="${esc(m.dose)}" size="8" aria-label="1 回の量"></td>` +
        `<td><input type="text" name="m_usage" value="${esc(m.usage)}" aria-label="飲み方"></td>` +
        `<td><input type="text" name="m_days" value="${esc(m.days)}" size="6" aria-label="日数"></td>` +
        `<td><input type="text" name="m_effect" value="${esc(m.effect)}" aria-label="効き目（全文）"></td>` +
        `<td><input type="text" name="m_caution" value="${esc(m.caution)}" aria-label="注意事項（全文）">` +
        `<input type="hidden" name="m_effect_s" value="${esc(m.effect_summary ?? '')}">` +
        `<input type="hidden" name="m_caution_s" value="${esc(m.caution_summary ?? '')}"></td></tr>`,
    )
    .join('');
}

export function reviewRoutes(ctx) {
  const page = (heading, body, extra) => ctx.page('/uploads', heading, body, extra);
  const notFound = () => ({ status: 404, text: 'Not Found' });
  // 予約の保存のあとの件数（足した件数・すでにあったので足さなかった件数）
  const saveCounts = (url) => {
    const added = url.searchParams.get('added');
    const dup = url.searchParams.get('dup');
    if (added === null && dup === null) return '';
    return `<div class="card ok"><p>予約を保存しました：新しく足した ${Number(added) || 0} 件、すでにあったので足さなかった ${Number(dup) || 0} 件</p></div>`;
  };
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
  function reviewPage(db, rec, error = '', force = false, info = '') {
    const r = rec.read;
    const template = r.provider?.name ? findTemplate(db, r.provider.name, r.kind) : null;
    const dup = template && isIsoDate(r.date) ? findDuplicate(db, template.id, r.date) : null;
    const notices = info ? [info] : [];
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
      `<div class="compare">` +
      photoViewer(`/pending/${rec.id}/photo`, '元の画像', r.rotate, `/pending/${rec.id}/rotate`) +
      `<div><form method="post" action="/uploads/${rec.id}/save">` +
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
      (r.kind === 'お薬リスト'
        ? `<div class="card"><h2>薬</h2><label for="presc">処方元</label><input type="text" id="presc" name="prescriber" value="${esc(r.prescriber ?? '')}">` +
          `<table><tr><th>名前</th><th>量</th><th>飲み方</th><th>日数</th><th>効き目</th><th>注意事項</th></tr>${medicineRows(r)}</table></div>`
        : '') +
      `<button type="submit">保存</button> </form>` +
      `<form method="post" action="/uploads/${rec.id}/delete" style="margin-top:12px"><button class="danger" type="submit">削除</button></form></div></div>`;
    return page('確認', body, { script: 'photo.js' });
  }

  return [
    {
      method: 'GET',
      re: /^\/uploads$/,
      handler: async (_req, _res, { url }) => {
        const saved = url.searchParams.get('saved');
        const list = listPending(ctx.dataDir, 'upload');
        const current = ctx.queue.current;
        const rows = list
          .map((rec) => {
            const status = pendingStatus(rec, current);
            const name = esc(rec.originalName || rec.file);
            if (status === '読み取り済み') {
              return `<a class="row card" href="/uploads/${rec.id}"><strong>${name}</strong><br><span class="sub">${status}　${readSummary(rec)}</span></a>`;
            }
            if (status === '失敗') {
              return (
                `<div class="row card"><strong>${name}</strong><br><span class="sub err">失敗　${esc(rec.error)}</span><br>` +
                `<form method="post" action="/uploads/${rec.id}/retry" style="display:inline"><button class="sec" type="submit">再読み取り</button></form> ` +
                `<form method="post" action="/uploads/${rec.id}/delete" style="display:inline"><button class="danger" type="submit">削除</button></form></div>`
              );
            }
            return `<div class="row card"><strong>${name}</strong><br>${status === '読み取り中' ? busyLabel('読み取り中…') : `<span class="sub">${status}</span>`}</div>`;
          })
          .join('');
        const busy = list.some((r) => !r.read && !r.error);
        const body =
          (saved ? '<div class="card ok"><p>保存しました</p></div>' : '') +
          saveCounts(url) +
          `<div class="card"><h2>画像アップロード</h2>` +
          `<p class="sub">何枚でも選べます。選んだ画像はすぐ送られ、裏で順に読み取ります。読み取り済みのものから確認して保存します。</p>` +
          uploadPicker('upload') +
          `</div>` +
          `<h2>一覧</h2>${rows || '<div class="card"><p>ありません</p></div>'}`;
        return page('画像アップロード', body, { script: 'upload.js', refresh: busy ? 5 : 0 });
      },
    },
    {
      method: 'GET',
      re: /^\/uploads\/([a-f0-9]{16})$/,
      handler: async (_req, _res, { match, url }) => {
        const rec = load(match[1]);
        if (!rec) return notFound();
        if (rec.error || !rec.read) {
          return page(
            '確認',
            `<div class="card warn"><p>${readSummary(rec, ctx.queue.current)}</p></div>` +
              (rec.error
                ? `<form method="post" action="/uploads/${rec.id}/retry"><button class="sec" type="submit">再読み取り</button></form> `
                : '') +
              `<form method="post" action="/uploads/${rec.id}/delete"><button class="danger" type="submit">削除</button></form>`,
            { refresh: rec.error ? 0 : 5 },
          );
        }
        return withDb((db) => reviewPage(db, rec, '', false, saveCounts(url)));
      },
    },
    {
      method: 'POST',
      re: /^\/uploads\/([a-f0-9]{16})\/retry$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec) return notFound();
        if (rec.error) {
          rec.error = '';
          savePending(ctx.dataDir, rec);
          ctx.queue.kick();
        }
        return { redirect: rec.purpose === 'template' ? `/templates/new/${rec.id}` : '/uploads' };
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
          if (!template) {
            return {
              ...reviewPage(
                db,
                rec,
                'テンプレートが未登録です。テンプレート登録を先に行ってください。',
                force,
              ),
              status: 409,
            };
          }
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
          if (r.kind === '採血結果' && r.items.length > 0) {
            const plan = planLabs(template, r.items);
            if (plan.keep.length === 0) {
              const list = plan.skipped.map((s) => `${s.name || '（名前なし）'}：${s.reason}`);
              return {
                ...reviewPage(
                  db,
                  rec,
                  `保存できる項目がなかったため、保存しませんでした。${list.join('、')}。テンプレートに項目を足してください。`,
                  force,
                ),
                status: 400,
              };
            }
          }
          const saved = saveReviewed(db, ctx.dataDir, rec, r, template);
          // 保存が済んだので記録を消す（画像は写真のフォルダへ移っている）
          deletePending(ctx.dataDir, rec);
          const next = listPending(ctx.dataDir, 'upload').find((p) => p.read);
          const base = next ? `/uploads/${next.id}` : '/uploads?saved=1';
          const counts =
            saved.appointments + saved.duplicates > 0
              ? `added=${saved.appointments}&dup=${saved.duplicates}`
              : '';
          const nextUrl = counts ? `${base}${base.includes('?') ? '&' : '?'}${counts}` : base;
          if (saved.skipped.length === 0) return { redirect: nextUrl };
          const lines = saved.skipped
            .map((s) => `<li>${esc(s.name || '（名前なし）')}：${esc(s.reason)}</li>`)
            .join('');
          return page(
            '保存しました',
            `<div class="card ok"><p>保存した項目：${saved.labs} 件</p></div>` +
              `<div class="card warn"><p>保存しなかった項目：${saved.skipped.length} 件</p><ul>${lines}</ul>` +
              '<p>テンプレートに項目を足すと、次から保存できます。</p>' +
              '<a class="btn sec" href="/templates">テンプレート</a></div>' +
              `<a class="btn" href="${nextUrl}">次へ</a>`,
          );
        });
      },
    },
  ];
}
