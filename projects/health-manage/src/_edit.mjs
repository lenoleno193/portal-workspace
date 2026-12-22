import { readFileSync, writeFileSync } from 'node:fs';
const p = 'review.js';
let s = readFileSync(p, 'utf8');
const rep = (a, b) => {
  if (!s.includes(a)) throw new Error('missing: ' + a.slice(0, 40));
  s = s.replace(a, () => b);
};

rep(
  "import { uploadPicker } from './uploads.js';",
  "import { uploadPicker } from './uploads.js';\nimport { pendingStatus } from './queue.js';",
);

rep(
  '// 保存する。画像を',
  `// 採血の項目を、保存するものと、保存しないもの（理由つき）に分ける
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

// 保存する。画像を`,
);
rep(
  'const saved = { appointments: 0, fee: 0, labs: 0, skipped: 0 };',
  'const saved = { appointments: 0, fee: 0, labs: 0, skipped: [] };',
);
rep(
  /      for \(const item of input\.items\) \{[\s\S]*?        saved\.labs\+\+;\n      \}/.exec(
    s,
  )[0],
  `      const plan = planLabs(template, input.items);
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
      }`,
);

rep('function readSummary(rec) {', 'function readSummary(rec, currentId = null) {');
rep(
  "  if (!r) return '読み取り中';",
  "  if (!r) return rec.id === currentId ? '読み取り中' : '待ち';",
);

rep(
  /        const rows = list\n[\s\S]*?\.join\(''\);\n/.exec(s)[0],
  `        const current = ctx.queue.current;
        const rows = list
          .map((rec) => {
            const status = pendingStatus(rec, current);
            const name = esc(rec.originalName || rec.file);
            if (status === '読み取り済み') {
              return \`<a class="row card" href="/uploads/\${rec.id}"><strong>\${name}</strong><br><span class="sub">\${status}\\u3000\${readSummary(rec)}</span></a>\`;
            }
            if (status === '失敗') {
              return (
                \`<div class="row card"><strong>\${name}</strong><br><span class="sub err">失敗\\u3000\${esc(rec.error)}</span><br>\` +
                \`<form method="post" action="/uploads/\${rec.id}/retry" style="display:inline"><button class="sec" type="submit">再読み取り</button></form> \` +
                \`<form method="post" action="/uploads/\${rec.id}/delete" style="display:inline"><button class="danger" type="submit">削除</button></form></div>\`
              );
            }
            return \`<div class="row card"><strong>\${name}</strong><br><span class="sub">\${status}</span></div>\`;
          })
          .join('');
        const busy = list.some((r) => !r.read && !r.error);
`,
);
rep(
  "return page('画像アップロード', body, { script: 'upload.js' });",
  "return page('画像アップロード', body, { script: 'upload.js', refresh: busy ? 5 : 0 });",
);
rep('<h2>確認待ち</h2>', '<h2>一覧</h2>');
rep(
  '順に読み取り、1 枚ずつ確認して保存します。',
  '選んだ画像はすぐ送られ、裏で順に読み取ります。読み取り済みのものから確認して保存します。',
);

rep(
  '            `<div class="card warn"><p>${readSummary(rec)}</p></div>` +',
  '            `<div class="card warn"><p>${readSummary(rec, ctx.queue.current)}</p></div>` +\n              (rec.error\n                ? `<form method="post" action="/uploads/${rec.id}/retry"><button class="sec" type="submit">再読み取り</button></form> `\n                : \'\') +',
);
rep(
  '<button class="danger" type="submit">削除</button></form>`,\n          );\n        }\n        return withDb((db) => reviewPage(db, rec));',
  '<button class="danger" type="submit">削除</button></form>`,\n            { refresh: rec.error ? 0 : 5 },\n          );\n        }\n        return withDb((db) => reviewPage(db, rec));',
);

rep(
  "    {\n      method: 'POST',\n      re: /^\\/uploads\\/([a-f0-9]{16})\\/delete$/,",
  `    {
      method: 'POST',
      re: /^\\/uploads\\/([a-f0-9]{16})\\/retry$/,
      handler: async (_req, _res, { match }) => {
        const rec = load(match[1]);
        if (!rec) return notFound();
        if (rec.error) {
          rec.error = '';
          savePending(ctx.dataDir, rec);
          ctx.queue.kick();
        }
        return { redirect: '/uploads' };
      },
    },
    {
      method: 'POST',
      re: /^\\/uploads\\/([a-f0-9]{16})\\/delete$/,`,
);

rep(
  '          if (!template) return { redirect: `/uploads/${rec.id}` };',
  `          if (!template) {
            return {
              ...reviewPage(
                db,
                rec,
                'テンプレートが未登録です。テンプレート登録を先に行ってください。',
                force,
              ),
              status: 409,
            };
          }`,
);
rep(
  '          saveReviewed(db, ctx.dataDir, rec, r, template);',
  `          if (r.kind === '採血結果' && r.items.length > 0) {
            const plan = planLabs(template, r.items);
            if (plan.keep.length === 0) {
              const list = plan.skipped.map((s) => \`\${s.name || '（名前なし）'}：\${s.reason}\`);
              return {
                ...reviewPage(
                  db,
                  rec,
                  \`保存できる項目がなかったため、保存しませんでした。\${list.join('、')}。テンプレートに項目を足してください。\`,
                  force,
                ),
                status: 400,
              };
            }
          }
          const saved = saveReviewed(db, ctx.dataDir, rec, r, template);`,
);
rep(
  "          return { redirect: next ? `/uploads/${next.id}` : '/uploads?saved=1' };",
  `          const nextUrl = next ? \`/uploads/\${next.id}\` : '/uploads?saved=1';
          if (saved.skipped.length === 0) return { redirect: nextUrl };
          const lines = saved.skipped
            .map((s) => \`<li>\${esc(s.name || '（名前なし）')}：\${esc(s.reason)}</li>\`)
            .join('');
          return page(
            '保存しました',
            \`<div class="card ok"><p>保存した項目：\${saved.labs} 件</p></div>\` +
              \`<div class="card warn"><p>保存しなかった項目：\${saved.skipped.length} 件</p><ul>\${lines}</ul>\` +
              '<p>テンプレートに項目を足すと、次から保存できます。</p>' +
              '<a class="btn sec" href="/templates">テンプレート</a></div>' +
              \`<a class="btn" href="\${nextUrl}">次へ</a>\`,
          );`,
);
writeFileSync(p, s);
