// テンプレート登録（設計書 7 節）：① 提案 → ② 項目を選ぶ → ③ 同じ検査をつなぐ → ④ 意味の説明 → ⑤ 登録
// ③④ は検査の数値がある紙のときだけ。料金と予約だけの紙では飛ばす
import { esc, busyLabel } from './views.js';
import { photoViewer } from './photoview.js';
import { uploadPicker } from './uploads.js';
import { readForm } from './http-util.js';
import { KINDS } from './reader.js';
import { loadPending, savePending, deletePending, isPendingId } from './pending.js';
import {
  PROVIDER_KINDS,
  listProviders,
  listTemplates,
  listLabItems,
  findLabItem,
  similarLabItems,
  normalizeName,
  getOrCreateProvider,
} from './store.js';

// 「決まった柱」：予約日・料金は、読み取った値をこの柱につなぐ
export const COLUMNS = {
  appointment_date: '予約日',
  department: '診療科',
  note: '内容',
  fee: '料金',
  lab_item: '検査項目',
  medicine: '薬',
};

// 紙の読み取り結果から、紙にある項目の候補を出す
export function proposeFields(read, paperKind = read.kind) {
  if (paperKind === '予約票') {
    const list = read.appointments ?? [];
    const fields = [{ name: '予約日', column: 'appointment_date' }];
    if (list.some((a) => a.department)) fields.push({ name: '診療科', column: 'department' });
    if (list.some((a) => a.note)) fields.push({ name: '内容', column: 'note' });
    if (read.fee !== null && read.fee !== undefined) fields.push({ name: '料金', column: 'fee' });
    return fields;
  }
  if (paperKind === '領収書') return [{ name: '料金', column: 'fee' }];
  if (paperKind === 'お薬リスト') return [{ name: '薬', column: 'medicine' }];
  if (paperKind === '採血結果') {
    return (read.items ?? [])
      .filter((i) => i.name)
      .map((i) => ({ name: i.name, column: 'lab_item', unit: i.unit }));
  }
  return [];
}

export function initWizard(read) {
  return {
    providerName: read.provider?.name ?? '',
    providerKind: PROVIDER_KINDS.includes(read.provider?.kind) ? read.provider.kind : '病院',
    paperKind: read.kind,
    fields: proposeFields(read).map((f) => ({ ...f, checked: true })),
    links: {},
    descriptions: {},
    descriptionsDone: false,
    descriptionError: '',
  };
}

const labFields = (wizard) => wizard.fields.filter((f) => f.checked && f.column === 'lab_item');

// 選んだ検査項目ごとに、すでにある同じ項目（auto）と、同じかもしれない候補を調べる
export function planLinks(items, wizard) {
  return labFields(wizard).map((f) => ({
    name: f.name,
    auto: findLabItem(items, f.name),
    candidates: similarLabItems(items, f.name),
  }));
}

export const needsLinkStep = (plan) => plan.some((p) => !p.auto && p.candidates.length > 0);

// つなぎ先が決まっていない（新しい項目になる）選んだ検査項目の名前
export function newLabNames(wizard) {
  return labFields(wizard)
    .filter((f) => typeof wizard.links[f.name] !== 'number')
    .map((f) => f.name);
}

// 同じ検査の自動つなぎ：すでにある項目と同じ名前ならつなぎ、候補がなければ新しい項目にする
export function applyAutoLinks(items, wizard) {
  for (const p of planLinks(items, wizard)) {
    if (p.auto) wizard.links[p.name] = p.auto.id;
    else if (p.candidates.length === 0) wizard.links[p.name] = 'new';
  }
}

// 登録する。同じ出し手・同じ紙の種類のテンプレートがすでにあれば Error('exists')
export function registerTemplate(db, wizard, read) {
  db.exec('BEGIN');
  try {
    const providerId = getOrCreateProvider(db, wizard.providerName, wizard.providerKind);
    const dup = db
      .prepare('SELECT id FROM templates WHERE provider_id = ? AND paper_kind = ?')
      .get(providerId, wizard.paperKind);
    if (dup) throw new Error('exists');
    const fields = [];
    for (const f of wizard.fields.filter((x) => x.checked)) {
      const out = { name: f.name, column: f.column };
      if (f.column === 'lab_item') {
        const link = wizard.links[f.name];
        let id = typeof link === 'number' ? link : null;
        if (id === null) {
          const unit = (read.items ?? []).find((i) => i.name === f.name)?.unit ?? f.unit ?? '';
          id = Number(
            db
              .prepare(
                'INSERT INTO lab_items (name, unit, description, aliases) VALUES (?, ?, ?, ?)',
              )
              .run(f.name, unit, String(wizard.descriptions[f.name] ?? '').trim(), '[]')
              .lastInsertRowid,
          );
        } else {
          addAlias(db, id, f.name);
        }
        out.labItemId = id;
      }
      fields.push(out);
    }
    const templateId = Number(
      db
        .prepare('INSERT INTO templates (provider_id, paper_kind, fields) VALUES (?, ?, ?)')
        .run(providerId, wizard.paperKind, JSON.stringify(fields)).lastInsertRowid,
    );
    db.exec('COMMIT');
    return { templateId, providerId };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// 別の書き方を、検査項目の別名として覚える（同じ書き方がすでにあれば何もしない）
function addAlias(db, id, name) {
  const row = db.prepare('SELECT name, aliases FROM lab_items WHERE id = ?').get(id);
  if (!row) return;
  const aliases = JSON.parse(row.aliases);
  const key = normalizeName(name);
  if ([row.name, ...aliases].some((n) => normalizeName(n) === key)) return;
  aliases.push(name);
  db.prepare('UPDATE lab_items SET aliases = ? WHERE id = ?').run(JSON.stringify(aliases), id);
}

// ---- 画面 ----

const STEP_NAMES = ['提案', '項目', '同じ検査', '意味の説明', '登録'];

function stepBar(current, skipped) {
  const items = STEP_NAMES.map((n, i) => {
    const num = i + 1;
    const label = `${num} ${n}${skipped.includes(num) ? '（不要）' : ''}`;
    return num === current ? `<strong>${esc(label)}</strong>` : esc(label);
  });
  return `<p class="sub">${items.join(' → ')}</p>`;
}

const hasLab = (wizard) => wizard.paperKind === '採血結果';
const skippedSteps = (wizard) => (hasLab(wizard) ? [] : [3, 4]);

const options = (list, selected) =>
  list
    .map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(v)}</option>`)
    .join('');

const formTag = (action, inner) => `<form method="post" action="${esc(action)}">${inner}</form>`;

export function templateRoutes(ctx) {
  const page = (heading, body, extra) => ctx.page('/templates', heading, body, extra);
  const notFound = () => ({ status: 404, text: 'Not Found' });

  // 画像の記録を読み、読み取りができていなければ null
  const load = (id) => {
    const rec = isPendingId(id) ? loadPending(ctx.dataDir, id) : null;
    return rec?.read ? rec : null;
  };
  const withDb = (fn) => {
    const db = ctx.openDb();
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };

  // 次の手順の場所を決める（③④ は要るときだけ）
  const afterItems = (db, rec) => {
    const items = listLabItems(db);
    applyAutoLinks(items, rec.wizard);
    if (needsLinkStep(planLinks(items, rec.wizard))) return 3;
    return newLabNames(rec.wizard).length > 0 ? 4 : 5;
  };

  return [
    {
      method: 'GET',
      re: /^\/templates$/,
      handler: async () =>
        withDb((db) => {
          const rows = listTemplates(db)
            .map(
              (t) =>
                `<tr><td>${esc(t.providerName)}</td><td>${esc(t.paperKind)}</td><td>${esc(t.fields.map((f) => f.name).join('、'))}</td></tr>`,
            )
            .join('');
          const labs = listLabItems(db)
            .map(
              (i) =>
                `<tr><td>${esc(i.name)}</td><td>${esc(i.unit)}</td><td>${esc(i.description)}</td></tr>`,
            )
            .join('');
          const body =
            `<div class="card"><h2>テンプレート登録</h2>` +
            `<p class="sub">登録していない紙の見本を選ぶと、AI が項目を提案します。</p>` +
            uploadPicker('template') +
            `</div>` +
            `<h2>登録済み</h2><div class="card">${
              rows
                ? `<table><tr><th>出し手</th><th>紙の種類</th><th>項目</th></tr>${rows}</table>`
                : '<p>まだありません</p>'
            }</div>` +
            (labs
              ? `<h2>検査項目</h2><div class="card"><table><tr><th>名前</th><th>単位</th><th>意味の説明</th></tr>${labs}</table></div>`
              : '');
          return page('テンプレート', body, { script: 'upload.js' });
        }),
    },
    {
      // ① 提案
      method: 'GET',
      re: /^\/templates\/new\/([a-f0-9]{16})$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec) return notFound();
        if (!rec.read) {
          // 読み取りは裏で進む。終わるまで待つ画面（自動で開き直す）
          const failed = Boolean(rec.error);
          return page(
            'テンプレート登録',
            failed
              ? `<div class="card warn"><p>読み取れませんでした（${esc(rec.error)}）</p></div>` +
                  `<form method="post" action="/uploads/${rec.id}/retry"><button class="sec" type="submit">再読み取り</button></form> ` +
                  `<form method="post" action="/uploads/${rec.id}/delete"><button class="danger" type="submit">削除</button></form>`
              : `<div class="card">${busyLabel('読み取り中…')}</div>`,
            { refresh: failed ? 0 : 3 },
          );
        }
        if (!rec.wizard) {
          rec.wizard = initWizard(rec.read);
          savePending(ctx.dataDir, rec);
        }
        const w = rec.wizard;
        return withDb((db) => {
          const names = listProviders(db)
            .map((p) => `<option value="${esc(p.name)}">`)
            .join('');
          const body =
            stepBar(1, skippedSteps(w)) +
            `<div class="compare">` +
            photoViewer(
              `/pending/${rec.id}/photo`,
              'アップロードした画像',
              rec.read?.rotate,
              `/pending/${rec.id}/rotate`,
            ) +
            `<div>` +
            formTag(
              `/templates/new/${rec.id}/1`,
              `<div class="card"><p class="sub">AI の提案です。違うところは直してください。</p>` +
                `<label for="pn">出し手の名前</label><input type="text" id="pn" name="providerName" value="${esc(w.providerName)}" list="providers" required>` +
                `<datalist id="providers">${names}</datalist>` +
                `<label for="pk">出し手の種類</label><select id="pk" name="providerKind">${options(PROVIDER_KINDS, w.providerKind)}</select>` +
                `<label for="pp">紙の種類</label><select id="pp" name="paperKind">${options(KINDS, w.paperKind)}</select></div>` +
                `<button type="submit">次へ</button>`,
            ) +
            `</div></div>`;
          return page('テンプレート登録', body, { script: 'photo.js' });
        });
      },
    },
    {
      method: 'POST',
      re: /^\/templates\/new\/([a-f0-9]{16})\/1$/,
      handler: async (req, _res, { match }) => {
        const rec = load(match[1]);
        const form = await readForm(req);
        if (!rec || !rec.wizard || !form) return notFound();
        const name = (form.get('providerName') ?? '').trim();
        if (!name) return { redirect: `/templates/new/${rec.id}` };
        const w = rec.wizard;
        const kind = form.get('paperKind');
        const providerKind = form.get('providerKind');
        w.providerName = name.slice(0, 100);
        w.providerKind = PROVIDER_KINDS.includes(providerKind) ? providerKind : w.providerKind;
        if (KINDS.includes(kind) && kind !== w.paperKind) {
          w.paperKind = kind;
          w.fields = proposeFields(rec.read, kind).map((f) => ({ ...f, checked: true }));
          w.links = {};
        }
        savePending(ctx.dataDir, rec);
        return { redirect: `/templates/new/${rec.id}/2` };
      },
    },
    {
      // ② 項目を選ぶ
      method: 'GET',
      re: /^\/templates\/new\/([a-f0-9]{16})\/2$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec?.wizard) return notFound();
        const w = rec.wizard;
        const rows = w.fields
          .map(
            (f, i) =>
              `<label style="color:inherit"><input type="checkbox" name="f" value="${i}"${f.checked ? ' checked' : ''}> ${esc(f.name)}` +
              (f.column === 'lab_item'
                ? ''
                : ` <span class="sub">→ ${esc(COLUMNS[f.column])}</span>`) +
              `</label>`,
          )
          .join('');
        const body =
          stepBar(2, skippedSteps(w)) +
          formTag(
            `/templates/new/${rec.id}/2`,
            `<div class="card"><p class="sub">残したい項目を選んでください。予約日・料金は決まった項目につながります。</p>${
              rows || '<p>読み取る項目はありません。</p>'
            }</div><a class="btn sec" href="/templates/new/${rec.id}">戻る</a> <button type="submit">次へ</button>`,
          );
        return page('テンプレート登録', body);
      },
    },
    {
      method: 'POST',
      re: /^\/templates\/new\/([a-f0-9]{16})\/2$/,
      handler: async (req, _res, { match }) => {
        const rec = load(match[1]);
        const form = await readForm(req);
        if (!rec?.wizard || !form) return notFound();
        const w = rec.wizard;
        const picked = new Set(form.getAll('f').map(Number));
        w.fields.forEach((f, i) => {
          f.checked = picked.has(i);
        });
        if (w.fields.length > 0 && picked.size === 0)
          return { redirect: `/templates/new/${rec.id}/2` };
        w.links = {};
        w.descriptionsDone = false;
        const step = withDb((db) => afterItems(db, rec));
        savePending(ctx.dataDir, rec);
        return { redirect: `/templates/new/${rec.id}/${step}` };
      },
    },
    {
      // ③ 同じ検査をつなぐ
      method: 'GET',
      re: /^\/templates\/new\/([a-f0-9]{16})\/3$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec?.wizard) return notFound();
        const w = rec.wizard;
        return withDb((db) => {
          const plan = planLinks(listLabItems(db), w).filter(
            (p) => !p.auto && p.candidates.length > 0,
          );
          const qs = plan
            .map((p, pi) =>
              p.candidates
                .map(
                  (c) =>
                    `<div class="card"><p>「${esc(p.name)}」は、前の「${esc(c.name)}」と同じですか？</p>` +
                    `<label style="display:inline;color:inherit"><input type="radio" name="same_${pi}_${c.id}" value="yes"> はい</label> ` +
                    `<label style="display:inline;color:inherit"><input type="radio" name="same_${pi}_${c.id}" value="no" checked> いいえ</label></div>`,
                )
                .join(''),
            )
            .join('');
          const body =
            stepBar(3, skippedSteps(w)) +
            formTag(
              `/templates/new/${rec.id}/3`,
              `${qs}<a class="btn sec" href="/templates/new/${rec.id}/2">戻る</a> <button type="submit">次へ</button>`,
            );
          return page('テンプレート登録', body);
        });
      },
    },
    {
      method: 'POST',
      re: /^\/templates\/new\/([a-f0-9]{16})\/3$/,
      handler: async (req, _res, { match }) => {
        const rec = load(match[1]);
        const form = await readForm(req);
        if (!rec?.wizard || !form) return notFound();
        const w = rec.wizard;
        const step = withDb((db) => {
          const plan = planLinks(listLabItems(db), w).filter(
            (p) => !p.auto && p.candidates.length > 0,
          );
          plan.forEach((p, pi) => {
            const yes = p.candidates.find((c) => form.get(`same_${pi}_${c.id}`) === 'yes');
            w.links[p.name] = yes ? yes.id : 'new';
          });
          return newLabNames(w).length > 0 ? 4 : 5;
        });
        savePending(ctx.dataDir, rec);
        return { redirect: `/templates/new/${rec.id}/${step}` };
      },
    },
    {
      // ④ 意味の説明（AI が作る。1 回だけ）
      method: 'GET',
      re: /^\/templates\/new\/([a-f0-9]{16})\/4$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec?.wizard) return notFound();
        const w = rec.wizard;
        const names = newLabNames(w);
        if (!w.descriptionsDone) {
          const r = await ctx.describeItems(names);
          w.descriptions = r.ok ? r.descriptions : {};
          w.descriptionError = r.ok ? '' : r.error;
          w.descriptionsDone = true;
          savePending(ctx.dataDir, rec);
        }
        const rows = names
          .map(
            (n, i) =>
              `<label for="d${i}">${esc(n)}</label><input type="text" id="d${i}" name="d${i}" value="${esc(w.descriptions[n] ?? '')}" maxlength="200">`,
          )
          .join('');
        const body =
          stepBar(4, skippedSteps(w)) +
          (w.descriptionError
            ? `<div class="card warn"><p>説明を作れませんでした。自分で書いてください（${esc(w.descriptionError)}）</p></div>`
            : '') +
          formTag(
            `/templates/new/${rec.id}/4`,
            `<div class="card"><p class="sub">一般的な意味だけを書きます。くわしくは主治医に。</p>${rows}</div>` +
              `<a class="btn sec" href="/templates/new/${rec.id}/2">戻る</a> <button type="submit">次へ</button>`,
          );
        return page('テンプレート登録', body);
      },
    },
    {
      method: 'POST',
      re: /^\/templates\/new\/([a-f0-9]{16})\/4$/,
      handler: async (req, _res, { match }) => {
        const rec = load(match[1]);
        const form = await readForm(req);
        if (!rec?.wizard || !form) return notFound();
        newLabNames(rec.wizard).forEach((n, i) => {
          rec.wizard.descriptions[n] = (form.get(`d${i}`) ?? '').trim().slice(0, 200);
        });
        savePending(ctx.dataDir, rec);
        return { redirect: `/templates/new/${rec.id}/5` };
      },
    },
    {
      // ⑤ 登録
      method: 'GET',
      re: /^\/templates\/new\/([a-f0-9]{16})\/5$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec?.wizard) return notFound();
        const w = rec.wizard;
        const chosen = w.fields.filter((f) => f.checked).map((f) => f.name);
        const body =
          stepBar(5, skippedSteps(w)) +
          `<div class="card"><table>` +
          `<tr><th>出し手</th><td>${esc(w.providerName)}（${esc(w.providerKind)}）</td></tr>` +
          `<tr><th>紙の種類</th><td>${esc(w.paperKind)}</td></tr>` +
          `<tr><th>項目</th><td>${esc(chosen.join('、') || 'なし')}</td></tr></table></div>` +
          formTag(
            `/templates/new/${rec.id}/5`,
            `<a class="btn sec" href="/templates/new/${rec.id}/2">戻る</a> <button type="submit">登録</button>`,
          );
        return page('テンプレート登録', body);
      },
    },
    {
      method: 'POST',
      re: /^\/templates\/new\/([a-f0-9]{16})\/5$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec?.wizard) return notFound();
        try {
          withDb((db) => registerTemplate(db, rec.wizard, rec.read));
        } catch (err) {
          if (err.message !== 'exists') throw err;
          return page(
            'テンプレート登録',
            '<div class="card warn"><p>この出し手と紙の種類は、すでに登録されています。</p></div><a class="btn sec" href="/templates">テンプレート</a>',
          );
        }
        if (rec.purpose === 'template') {
          // 見本だけの画像は、登録が済んだら残さない
          deletePending(ctx.dataDir, rec);
          return { redirect: '/templates' };
        }
        // 紙の読み取りに戻る（読み取り結果の出し手・紙の種類は、登録した内容にそろえる）
        rec.read.provider = { name: rec.wizard.providerName, kind: rec.wizard.providerKind };
        rec.read.kind = rec.wizard.paperKind;
        rec.wizard = null;
        savePending(ctx.dataDir, rec);
        return { redirect: `/uploads/${rec.id}` };
      },
    },
  ];
}
