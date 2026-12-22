import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import {
  chatHtml,
  esc,
  fillMarks,
  homePage,
  layout,
  linkDocs,
  loginPage,
  markdownHtml,
  markdownPage,
  newProjectPage,
  notFoundPage,
  pickDoc,
  pmLink,
  pmPage,
  projectHead,
  projectPage,
  projectsPage,
  sideProjectsHtml,
  summaryHtml,
  summaryText,
  taskCardHtml,
  taskPlacement,
  wishesPage,
  wishesParts,
} from '../views.js';

const sampleTask = (active, label) => ({
  id: 't1',
  project: 'portal',
  state: active ? 'trial' : 'done',
  label,
  active,
  instruction: '直す',
  log: [],
  elapsedSec: 5,
  canReflect: active,
  canCancel: active,
});

test('作業の札は、進んでいる作業のときだけ出す（終わった作業は出さない）', () => {
  const run = taskPlacement(sampleTask(true, '試作で確認待ち'), { from: '' });
  assert.match(run.activeHtml, /本番に反映/);
  assert.equal(run.doneHtml, '');
  const empty = { activeHtml: '', doneHtml: '' };
  assert.deepEqual(taskPlacement(sampleTask(false, '反映した'), { from: '' }), empty);
  assert.deepEqual(taskPlacement(null, { from: '' }), empty);
});

test('相談の画面では、進んでいる作業の札だけが会話の後ろに来る', () => {
  const page = (task) =>
    pmPage({
      project: { id: 'portal', title: 'ポータル' },
      chat: { messages: [] },
      status: { running: false, elapsedSec: 0 },
      from: '',
      task,
    });
  const fin = page(sampleTask(false, '失敗'));
  assert.ok(!fin.includes('class="card task"'));
  const run = page(sampleTask(true, '試作で確認待ち'));
  assert.ok(run.indexOf('id="chat"') < run.indexOf('本番に反映</button>'));
  assert.ok(!run.includes('前の作業'));
});

test('資料の場所は、その会話のプロジェクトの資料を見る画面へのリンクになる', () => {
  assert.equal(
    linkDocs('見てください：portal/docs/plan.html。', 'portal'),
    '見てください：<a href="/p/portal/docs/plan.html">portal/docs/plan.html</a>。',
  );
  assert.equal(
    linkDocs('docs/a.md と docs/b.txt', 'alpha'),
    '<a href="/p/alpha/docs/a.md">docs/a.md</a> と docs/b.txt',
  );
});

test('projects/<名前>/docs/〜 の形なら、その名前を使う', () => {
  assert.equal(
    linkDocs('projects/beta/docs/x.md', 'alpha'),
    '<a href="/p/beta/docs/x.md">projects/beta/docs/x.md</a>',
  );
});

test('.html と .md 以外、.. を含むものはリンクにしない', () => {
  for (const t of ['docs/a.txt', 'docs/../secret.md', 'docs/a/../b.html', 'xdocs/a.md']) {
    assert.equal(linkDocs(t, 'portal'), t);
  }
});

test('HTML を埋め込もうとする文字は無害のまま', () => {
  const out = linkDocs(esc('<script>docs/a.md</script> docs/<b>.md'), 'portal');
  assert.ok(!out.includes('<script>'));
  assert.ok(!out.includes('<b>'));
  assert.match(
    out,
    /&lt;script&gt;<a href="\/p\/portal\/docs\/a\.md">docs\/a\.md<\/a>&lt;\/script&gt;/,
  );
});

test('相談の画面の様子見は、ログイン切れとつながらない時の知らせを持つ', () => {
  const html = pmPage({
    project: { id: 'portal', title: 'ポータル' },
    chat: { messages: [] },
    status: { running: false, elapsedSec: 0 },
    from: '',
  });
  assert.ok(html.includes('ログインが切れました。ページを読み直して、ログインし直してください'));
  assert.ok(html.includes('ポータルにつながりません。少し待って読み直してください'));
  assert.ok(html.includes('r.redirected'));
  assert.ok(html.includes('30000'));
});

test('要望の画面：足す欄・ためた要望の選択と消す・済・作業の記録（閉じた枠）が出る', () => {
  const project = { id: 'alpha', title: 'アルファ' };
  const wishes = [
    { id: 'w1', text: 'ボタンを大きく', source: 'direct', state: 'saved', createdAt: 0 },
    { id: 'w2', text: '色を変える', source: 'pm', state: 'saved', createdAt: 0 },
    { id: 'w3', text: '作っている最中', source: 'direct', state: 'making', createdAt: 0 },
    { id: 'w4', text: '終わったもの', source: 'direct', state: 'done', createdAt: 0, doneAt: 0 },
  ];
  const records = [{ ...sampleTask(false, '反映した'), finishedAt: 0, result: '成功' }];
  const html = wishesPage({ project, wishes, records });
  assert.match(html, /action="\/projects\/alpha\/wishes\/add"/);
  assert.match(html, /name="id" value="w1"/);
  assert.match(html, /name="id" value="w2"/);
  assert.ok(!html.includes('value="w3"'));
  assert.match(html, /まとめて作る/);
  assert.match(html, /formaction="\/projects\/alpha\/wishes\/delete"/);
  assert.match(html, /終わったもの/);
  assert.match(html, /<details class="prevtask" data-id="t1"><summary>[^<]*反映した/);
  assert.ok(!html.includes('<details open'));
  assert.ok(!html.includes('http-equiv="refresh"'));
  // 進んでいる作業があれば札が出る
  const live = wishesPage({
    project,
    wishes,
    task: sampleTask(true, '試作で確認待ち'),
  });
  assert.match(live, /action="\/projects\/portal\/task\/t1\/reflect"/);
  assert.match(live, /name="from" value="\/projects\/alpha\/wishes"/);
});

test('会話の依頼の札：反映済み（done）の作業のものだけ出さない', () => {
  const msgs = [
    { role: 'pm', kind: 'request', text: '直す A', taskId: 't1' },
    { role: 'pm', kind: 'request', text: '直す B', taskId: 't2' },
  ];
  const ctx = {
    base: '/projects/alpha/pm',
    from: '',
    project: 'alpha',
    doneTaskIds: new Set(['t1']),
  };
  const html = chatHtml(msgs, ctx);
  assert.ok(!html.includes('直す A'));
  assert.match(html, /直す B/);
});

test('相談の画面：上に固定する帯と、開いたとき一番下へ行く script', () => {
  const html = pmPage({
    project: { id: 'alpha', title: 'A' },
    chat: { messages: [] },
    status: { running: false, elapsedSec: 0 },
    from: '',
  });
  assert.ok(!html.includes('pmbar'));
  assert.match(html, /class="fixtop"[\s\S]*class="crumb"[\s\S]*PM との相談[\s\S]*<main[ >]/);
  assert.ok(!html.includes('戻る'));
  assert.match(html, /window\.scrollTo\(0, document\.body\.scrollHeight\)/);
  assert.ok(!html.includes('scrollIntoView'));
});

test('依頼の札：3 つのボタン（頼む・足す・却下）。却下は控えめで確かめの窓つき。却下した札は出さない', () => {
  const ctx = { base: '/projects/alpha/pm', from: '', project: 'alpha' };
  const msg = { role: 'pm', kind: 'request', text: '直す A' };
  const html = chatHtml([msg], ctx);
  assert.match(
    html,
    /直す担当に頼む[\s\S]*要望に足す[\s\S]*action="\/projects\/alpha\/pm\/reject"[^>]*onsubmit="return confirm\('この札を却下しますか'\)"[\s\S]*<button class="btn sub sm" type="submit">却下<\/button>/,
  );
  assert.equal(chatHtml([{ ...msg, rejectedAt: '2026-12-15T00:00:00.000Z' }], ctx), '');
});

test('要約：1 行目を、印を外して出す。2 行以上のときだけ全文を見る。4 か所で同じ形', () => {
  assert.equal(summaryText('\n\n- **太字** の直し\n二行目'), '太字 の直し');
  assert.equal(summaryText('* 点\n次'), '点');
  const one = summaryHtml('一行だけ', 'k');
  assert.match(one, /^<div class="sum">一行だけ<\/div>$/);
  assert.ok(!one.includes('全文を見る'));
  const text = '**大事**な直し\n- 詳しく <b>1</b>\n詳しく 2';
  const many = summaryHtml(text, 'k');
  assert.match(
    many,
    /^<div class="sum">大事な直し<\/div><details class="full" data-id="k"><summary>全文を見る<\/summary>/,
  );
  assert.ok(many.includes('&lt;b&gt;1&lt;/b&gt;'));

  const project = { id: 'alpha', title: 'A' };
  const wishes = [
    { id: 'w1', text, state: 'making', source: 'pm', createdAt: 0 },
    { id: 'w2', text, state: 'done', source: 'pm', createdAt: 0, doneAt: 0 },
    { id: 'w3', text, state: 'saved', source: 'pm', createdAt: 0 },
  ];
  const instruction = text;
  const task = { ...sampleTask(true, '試作で確認待ち'), instruction };
  const p = wishesParts({
    project,
    wishes,
    task,
    records: [{ ...sampleTask(false, '反映した'), instruction, finishedAt: 0 }],
  });
  const form = /<div class="sum">大事な直し<\/div><details class="full"[^>]*><summary>全文を見る/;
  assert.match(p.goingHtml, form);
  assert.match(p.doneHtml, form);
  assert.match(p.taskHtml, new RegExp('指示：' + form.source));
  assert.match(
    p.recordsHtml,
    /<summary>[^<]*反映した：<span class="sum">大事な直し<\/span><\/summary>/,
  );
  assert.match(taskCardHtml(task, { from: '' }), form);
  // ためた要望は、今のまま全文
  assert.ok(p.savedHtml.includes('**大事**な直し'));
  assert.ok(!p.savedHtml.includes('全文を見る'));
});

test('相談の画面の 2 秒ごとの描き直しで、開いた枠を閉じ直さない', () => {
  const html = pmPage({
    project: { id: 'alpha', title: 'A' },
    chat: { messages: [] },
    status: { running: false, elapsedSec: 0 },
    from: '',
  });
  const code = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(code.includes('put(taskbox, s.taskHtml)'));
  assert.ok(code.includes("querySelectorAll('details[open]')"));
});

test('古い要望の札（kind が wish）は、押したかどうかにかかわらず出さない', () => {
  const ctx = { base: '/projects/alpha/pm', from: '', project: 'alpha' };
  assert.equal(chatHtml([{ role: 'pm', kind: 'wish', text: '夜は暗く' }], ctx), '');
  assert.equal(chatHtml([{ role: 'pm', kind: 'wish', text: '夜は暗く', wishId: 'w1' }], ctx), '');
});

test('依頼の札：2 つのボタンを並べ、片方を押したらもう片方は押せない。済んだ札は出さない', () => {
  const ctx = {
    base: '/projects/alpha/pm',
    from: '',
    project: 'alpha',
    doneTaskIds: new Set(['t9']),
  };
  const fresh = chatHtml([{ role: 'pm', kind: 'request', text: '直す A' }], ctx);
  assert.match(fresh, /直す担当に頼む/);
  assert.match(fresh, /要望に足す/);
  assert.match(fresh, /action="\/projects\/alpha\/pm\/request"/);
  assert.match(fresh, /action="\/projects\/alpha\/pm\/wish"/);
  // 頼んだ後（進行中）：札は残り、ボタンは無い
  const asked = chatHtml([{ role: 'pm', kind: 'request', text: '直す A', taskId: 't1' }], ctx);
  assert.match(asked, /頼みました/);
  assert.ok(!asked.includes('<form'));
  // 要望に足した後、失敗・やめた・反映した作業の札は出さない
  assert.equal(chatHtml([{ role: 'pm', kind: 'request', text: 'A', wishId: 'w1' }], ctx), '');
  assert.equal(chatHtml([{ role: 'pm', kind: 'request', text: 'A', taskId: 't9' }], ctx), '');
  // 会話のほかの発言は残る
  const mixed = chatHtml(
    [
      { role: 'you', text: 'こんにちは' },
      { role: 'pm', kind: 'request', text: 'A', wishId: 'w1' },
      { role: 'pm', kind: 'request', text: 'B' },
    ],
    ctx,
  );
  assert.match(mixed, /こんにちは/);
  assert.match(mixed, /B/);
});

test('script が構文エラーにならない（相談の画面・要望の画面）', () => {
  const project = { id: 'alpha', title: 'A' };
  const pages = [
    pmPage({
      project,
      chat: { messages: [] },
      status: { running: false, elapsedSec: 0 },
      from: '',
    }),
    wishesPage({ project, wishes: [] }),
  ];
  for (const html of pages) {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(scripts.length > 0);
    for (const code of scripts) assert.doesNotThrow(() => new vm.Script(code));
  }
});

test('要望の画面：5 つの部分に分かれ、script に \\ を使わず、/wishes/status を見る', () => {
  const project = { id: 'alpha', title: 'A' };
  const html = wishesPage({ project, wishes: [] });
  for (const id of ['wsaved', 'wgoing', 'wtask', 'wdone', 'wrecords']) {
    assert.ok(html.includes(`id="${id}"`));
  }
  // 5 つの見出しは開いた枠で、描き直す id は枠の中にある
  for (const [sec, title, id] of [
    ['add', '要望を足す', null],
    ['saved', 'ためた要望', 'wsaved'],
    ['going', '進んでいる作業', 'wgoing'],
    ['done', '済んだ要望', 'wdone'],
    ['records', '作業の記録', 'wrecords'],
  ]) {
    const re = new RegExp(
      `<details class="sec" open data-sec="${sec}"><summary>${title}</summary>[\\s\\S]*?</details>`,
    );
    const m = html.match(re);
    assert.ok(m, sec);
    if (id) assert.ok(m[0].includes(`id="${id}"`));
  }
  assert.equal((html.match(/<details class="sec" open/g) || []).length, 5);
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .find((c) => c.includes('var base'));
  assert.ok(!code.includes('\\'));
  assert.ok(code.includes('localStorage'));
  assert.ok(code.includes("base + '/status'"));
  assert.ok(code.includes("var base = '/projects/alpha/wishes'"));
});

test('要望の画面の部品：作業の札・記録の枠に目印があり、経過秒数は様子見のときは空', () => {
  const project = { id: 'alpha', title: 'A' };
  const records = [{ ...sampleTask(false, '反映した'), finishedAt: 0 }];
  const p = wishesParts({
    project,
    wishes: [],
    task: sampleTask(true, 'x'),
    records,
  });
  assert.match(p.taskHtml, /<span class="tsec"><\/span>/);
  assert.match(p.recordsHtml, /data-id="t1"/);
  assert.match(p.savedHtml, /ためた要望はありません/);
});

test('相談の画面とプロジェクトの画面に、要望と作業の記録へのリンクがある', () => {
  const project = { id: 'alpha', title: 'アルファ' };
  const pmHtml = pmPage({
    project,
    chat: { messages: [] },
    status: { running: false, elapsedSec: 0 },
    from: '',
  });
  assert.match(pmHtml, /href="\/projects\/alpha\/wishes"/);
  assert.match(
    projectPage(project, [], { project: 'alpha', from: '/projects/alpha' }),
    /href="\/projects\/alpha\/wishes"/,
  );
});

const crumbOf = (html) => html.match(/<nav class="crumb">([\s\S]*?)<\/nav>/)[1];
const pmOf = (from) =>
  crumbOf(
    pmPage({
      project: { id: 'alpha', title: 'アルファ' },
      chat: { messages: [] },
      status: { running: false, elapsedSec: 0 },
      from,
    }),
  );

test('パンくず：名前とリンク先の組を、最後だけリンクなしで出す。スマホ用の 2 段は css で出す', () => {
  const html = layout({
    title: 't',
    crumb: [['トップ', '/'], ['作る', '/projects'], ['<名前>']],
    body: '',
  });
  assert.match(
    crumbOf(html),
    /^<div class="in"><a class="c" href="\/">トップ<\/a><span class="sep"> ＞ <\/span><a class="c" href="\/projects">作る<\/a><span class="sep"> ＞ <\/span><span class="c">&lt;名前&gt;<\/span><\/div>$/,
  );
  assert.ok(!layout({ title: 't', body: '' }).includes('class="crumb"'));
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /max-width:560px[\s\S]*nth-last-child\(n\+4\)\{display:none\}/);
  assert.match(css, /a\.c:nth-last-child\(3\)::before\{content:"‹ "/);
  assert.match(css, /\.crumb \.c\{[^}]*min-height:44px/);
});

test('PM の画面のパンくず：親は来た元の画面。名前が分からないときはプロジェクト', () => {
  assert.match(pmOf('/'), /href="\/">トップ<\/a>.*<span class="c">PM との相談<\/span>/s);
  assert.ok(!pmOf('/').includes('作る'));
  assert.match(
    pmOf('/projects'),
    /href="\/projects">作る<\/a><span class="sep"> ＞ <\/span><span class="c">PM/,
  );
  assert.match(
    pmOf('/projects/alpha?x=1'),
    /href="\/projects\/alpha\?x=1">アルファ<\/a><span class="sep"> ＞ <\/span><span class="c">PM/,
  );
  assert.match(
    pmOf('/projects/alpha/wishes'),
    /href="\/projects\/alpha">アルファ<\/a>.*href="\/projects\/alpha\/wishes">要望と作業の記録<\/a><span class="sep"> ＞ <\/span><span class="c">PM/s,
  );
  assert.match(
    pmOf('/p/alpha/docs/note.md'),
    /href="\/p\/alpha\/docs\/note\.md">note\.md<\/a><span class="sep"> ＞ <\/span><span class="c">PM/,
  );
  for (const from of ['', '/p/alpha/docs/x.html', '/projects/other']) {
    assert.match(
      pmOf(from),
      /href="\/projects\/alpha">アルファ<\/a><span class="sep"> ＞ <\/span><span class="c">PM/,
      from,
    );
  }
});

test('各画面の下の帯：左に行けるリンク、右に PM に相談。起こす・ログインにはない', () => {
  const project = { id: 'alpha', title: 'アルファ' };
  const ask = { project: 'alpha', from: '/x' };
  const bar = (html) => html.match(/<div class="askbar">[\s\S]*?<\/div><\/div>/)[0];
  assert.match(
    bar(homePage({ project: 'portal', from: '/' })),
    /<div class="in"><a class="btn pm"[^>]*aria-label="PM に相談（ポータル）">PM相談<\/a>/,
  );
  assert.match(
    bar(projectsPage([], { project: 'portal', from: '/projects' })),
    /<a class="btn sub" href="\/projects\/new" aria-label="＋ 新しいプロジェクト">新規<\/a><a class="btn pm"[^>]*>PM相談</,
  );
  assert.match(
    bar(projectPage(project, [], ask)),
    /<a class="btn sub" href="#docs" aria-label="資料">資料<\/a><a class="btn sub" href="\/projects\/alpha\/wishes" aria-label="要望と作業の記録">要望<\/a><a class="btn pm"[^>]*>PM相談</,
  );
  assert.match(
    bar(wishesPage({ project, wishes: [] })),
    /<a class="btn sub" href="\/projects\/alpha#docs" aria-label="資料">資料<\/a><span class="btn sub on" aria-current="page" aria-label="要望と作業の記録">要望<\/span><a class="btn pm"[^>]*>PM相談</,
  );
  assert.match(
    bar(markdownPage(project, 'a.md', 'x', ask)),
    /<span class="btn sub on" aria-current="page" aria-label="資料">資料<\/span><a class="btn sub" href="\/projects\/alpha\/wishes" aria-label="要望と作業の記録">要望<\/a><a class="btn pm"[^>]*>PM相談</,
  );
  // 名前にプロジェクト名は付けない。今いる画面はリンクでなく aria-current を持つ
  const here = bar(wishesPage({ project, wishes: [] }));
  assert.ok(!here.includes('PM相談（'));
  assert.ok(!/<a [^>]*>要望<\/a>/.test(here));
  assert.ok(!here.includes('<b>'));
  assert.ok(!newProjectPage().includes('askbar'));
  assert.ok(!loginPage().includes('askbar'));
  assert.ok(!projectPage(project, [], ask).includes('PM と話す'));
  assert.ok(!wishesPage({ project, wishes: [] }).includes('>PM に相談</a>'));
});

test('相談の画面：上の帯の右端に、要望と作業の記録へのボタン（入力欄の上には置かない）', () => {
  const html = pmPage({
    project: { id: 'alpha', title: 'アルファ' },
    chat: { messages: [] },
    status: { running: false, elapsedSec: 0 },
    from: '',
  });
  assert.match(
    html,
    /<nav class="crumb"><div class="in"><a class="btn sub sm end" href="\/projects\/alpha\/wishes" aria-label="要望と作業の記録">要望<\/a>/,
  );
  assert.match(html, /<div class="chatdock">\s*<form class="chatform"/);
  assert.ok(!html.includes('class="askbar"'));
});

test('見出し・太字・行の中のコード・横線・段落が変わる', () => {
  assert.equal(markdownHtml('# 大\n## 中\n### 小', 'p'), '<h3>大</h3><h4>中</h4><h5>小</h5>');
  assert.equal(
    markdownHtml('**太** と `code` です\n次の行\n\n別の段落', 'p'),
    '<p><strong>太</strong> と <code>code</code> です<br>次の行</p><p>別の段落</p>',
  );
  assert.equal(markdownHtml('上\n\n---\n\n下', 'p'), '<p>上</p><hr><p>下</p>');
  assert.equal(markdownHtml('`**x**`', 'p'), '<p><code>**x**</code></p>');
});

test('箇条書き・番号付きは、字下げで 1 段だけ入れ子になる', () => {
  assert.equal(markdownHtml('- a\n- b', 'p'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(markdownHtml('1. a\n2. b', 'p'), '<ol><li>a</li><li>b</li></ol>');
  assert.equal(
    markdownHtml('- a\n  - a1\n- b', 'p'),
    '<ul><li>a<ul><li>a1</li></ul></li><li>b</li></ul>',
  );
});

test('表は見出し行と本文の行になる', () => {
  const out = markdownHtml('| 名前 | **値** |\n| --- | --- |\n| a | `b` |\n\n後', 'p');
  assert.equal(
    out,
    '<div class="tablebox"><table><tr><th>名前</th><th><strong>値</strong></th></tr><tr><td>a</td><td><code>b</code></td></tr></table></div><p>後</p>',
  );
});

test('コードの塊の中は変換せず、HTML も無害', () => {
  const out = markdownHtml('前\n```js\n# not **h** <b>x</b>\n- no\n```\n後', 'p');
  assert.equal(
    out,
    '<p>前</p><pre><code># not **h** &lt;b&gt;x&lt;/b&gt;\n- no</code></pre><p>後</p>',
  );
});

test('HTML を埋め込もうとしても、どの形でもタグにならない', () => {
  const md =
    '# <img src=x onerror=1>\n**<script>**\n- <b>x</b>\n| <i> |\n| --- |\n| <u> |\n`<a>`\n```\n<s>\n```';
  const out = markdownHtml(md, 'p');
  for (const t of ['<img', '<script', '<b>', '<i>', '<u>', '<a>', '<s>']) {
    assert.ok(!out.includes(t), t);
  }
});

test('コードの中の資料の場所もリンクになる', () => {
  assert.equal(
    markdownHtml('`portal/docs/plan.html` を見て', 'portal'),
    '<p><code><a href="/p/portal/docs/plan.html">portal/docs/plan.html</a></code> を見て</p>',
  );
});

test('PM の通常の返事だけ変換し、自分・お知らせ・依頼はそのまま', () => {
  const ctx = { base: '/p/portal/pm', from: '', project: 'portal' };
  const html = chatHtml(
    [
      { role: 'pm', text: '**a**' },
      { role: 'you', text: '**b**' },
      { role: 'pm', kind: 'note', text: '**c**' },
      { role: 'pm', kind: 'request', text: '**d**' },
    ],
    ctx,
  );
  assert.match(html, /<strong>a<\/strong>/);
  assert.ok(html.includes('**b**') && html.includes('**c**') && html.includes('**d**'));
});

test('自分の長い発言だけ、最初の 6 行を出して全文を details にたたむ', () => {
  const ctx = { base: '/p/portal/pm', from: '', project: 'portal' };
  const lines = (n) => Array.from({ length: n }, (_, i) => `行${i + 1}`).join('\n');
  const one = (m) => chatHtml([m], ctx);
  assert.ok(!one({ role: 'you', text: lines(8) }).includes('<details'));
  assert.ok(!one({ role: 'you', text: 'あ'.repeat(600) }).includes('<details'));
  const nine = one({ role: 'you', text: lines(9) });
  assert.match(
    nine,
    /<details data-id="0"><summary>全文を表示（残り 3 行）<\/summary>行1\n.*行9<\/details>/s,
  );
  assert.ok(
    nine.indexOf('行6') < nine.indexOf('<details') &&
      nine.indexOf('行7') > nine.indexOf('<details'),
  );
  const long = one({ role: 'you', text: 'あ'.repeat(601) });
  assert.ok(long.includes('<details') && long.includes('あ'.repeat(601)));
  assert.ok(!one({ role: 'pm', text: lines(20) }).includes('<details'));
  const img = one({ role: 'you', text: lines(9), images: ['20261222-184106-abcdef12.png'] });
  assert.ok(
    img.includes('<div class="thumbs">') &&
      img.indexOf('</details>') < img.indexOf('class="thumbs"'),
  );
});

test('相談の画面の script は、構文エラーにならない', () => {
  const html = pmPage({
    project: { id: 'portal', title: 'ポータル' },
    chat: { messages: [] },
    status: { running: false, elapsedSec: 0 },
    from: '',
  });
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length > 0);
  for (const code of scripts) assert.doesNotThrow(() => new Function(code));
});

test('左の列：作る｜使う（使うは押せない）・プロジェクトの一覧の印。トップのリンクはない', () => {
  const project = { id: 'alpha', title: 'A' };
  const ask = { project: 'alpha', from: '/projects/alpha' };
  const html = projectPage(project, [], ask);
  const side = /<nav class="side"[\s\S]*?<\/nav>/.exec(html)[0];
  assert.match(side, /<span class="m on" aria-current="true">作る<\/span>/);
  assert.match(
    side,
    /<span class="m off" role="link" aria-disabled="true" title="準備中です">使う<small>準備中<\/small><\/span>/,
  );
  assert.match(side, /<!--sideprojects:alpha-->/); // 一覧の中身は、サーバーが差し替える
  assert.ok(!side.includes('href="/"') && !side.includes('トップ'));
  // 新規作成の画面は、印の id が @new
  assert.match(newProjectPage(), /<!--sideprojects:@new-->/);
  assert.match(homePage({ project: 'portal', from: '/' }), /<!--sideprojects:-->/);
});

test('左の列の一覧：今のプロジェクトを強調し、札と省略用の title を付ける。最後に「＋ 新規作成」', () => {
  const projects = [
    { id: 'portal', title: 'ポータル' },
    { id: 'alpha', title: 'A<b>' },
  ];
  const live = { project: 'alpha', state: 'trial', active: true };
  const list = sideProjectsHtml(projects, 'alpha', live);
  assert.match(
    list,
    /<a class="pj" href="\/projects\/portal" title="ポータル"><span class="pn">ポータル<\/span><\/a>/,
  );
  assert.match(
    list,
    /<a class="pj on" href="\/projects\/alpha" title="A&lt;b&gt;" aria-current="true">/,
  );
  assert.match(list, /試作で確認待ち/);
  assert.match(
    list,
    /<li><a class="pj add" href="\/projects\/new"><span class="pn">＋ 新規作成<\/span><\/a><\/li><\/ul>$/,
  );
  // 一つもなくても、新規作成は出る。新規作成の画面では今の場所になる
  assert.match(sideProjectsHtml([], ''), /＋ 新規作成/);
  assert.match(sideProjectsHtml(projects, '@new'), /<span class="pj add on" aria-current="page">/);
  const page = '<!--sideprojects:alpha--><!--pill:alpha--><!--pill:portal-->';
  const filled = fillMarks(page, { projects, live });
  assert.ok(!filled.includes('<!--'));
  assert.equal((filled.match(/試作で確認待ち/g) ?? []).length, 2); // 一覧の中と、プロジェクト名の横
  assert.equal(fillMarks('<!--pill:alpha-->', { projects }), '');
});

test('PC ではトップと一覧を出さない：覚えた id が一覧にあれば、そこへ。無ければ先頭、空なら新規作成', () => {
  const projects = [
    { id: 'portal', title: 'ポータル', docCount: 0, updated: null },
    { id: 'alpha', title: 'A', docCount: 0, updated: null },
  ];
  const code = (html) =>
    [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map((m) => m[1])
      .find((c) => c.includes('location.replace'));
  const run = (html, { wide = true, last = null } = {}) => {
    const calls = [];
    const style = {};
    const ctx = {
      matchMedia: () => ({ matches: wide }),
      localStorage: { getItem: () => last },
      document: { documentElement: { style } },
      location: { replace: (u) => calls.push(u) },
      encodeURIComponent,
    };
    new Function(...Object.keys(ctx), code(html))(...Object.values(ctx));
    return { calls, hidden: style.visibility === 'hidden' };
  };
  const home = homePage({ project: 'portal', from: '/' }, projects);
  assert.deepEqual(run(home, { last: 'alpha' }).calls, ['/projects/alpha']);
  assert.deepEqual(run(home, { last: 'gone' }).calls, ['/projects/portal']); // 一覧に無い id は使わない
  assert.deepEqual(run(home, { last: '../evil' }).calls, ['/projects/portal']);
  assert.deepEqual(run(home).calls, ['/projects/portal']);
  assert.ok(run(home).hidden);
  assert.deepEqual(run(homePage({ project: 'portal', from: '/' }, []), { last: 'alpha' }).calls, [
    '/projects/new',
  ]);
  assert.deepEqual(
    run(projectsPage(projects, { project: 'portal', from: '/projects' }), { last: 'alpha' }).calls,
    ['/projects/alpha'],
  );
  // スマホ（幅 1000px 未満）は移さず、画面を隠さない
  const phone = run(home, { wide: false, last: 'alpha' });
  assert.deepEqual(phone.calls, []);
  assert.ok(!phone.hidden);
  // 一覧の id は、script の中で < を逃がしてある
  assert.ok(
    !code(homePage({ project: 'portal', from: '/' }, [{ id: '</script>' }])).includes('</script>'),
  );
  // 今のプロジェクトを覚える（プロジェクトの画面だけ）
  assert.match(
    projectPage({ id: 'alpha', title: 'A' }, [], null),
    /localStorage\.setItem\('portal:lastProject',"alpha"\)/,
  );
  assert.ok(!homePage(null, projects).includes('setItem'));
});

test('PM との区切り線：右の区画がある画面にだけ、separator と幅の script が付く', () => {
  const ask = { project: 'alpha', from: '/projects/alpha' };
  const html = projectPage({ id: 'alpha', title: 'A' }, [], ask);
  assert.match(
    html,
    /<div class="pmsplit" id="pmsplit" role="separator" aria-orientation="vertical"[^>]*tabindex="0"/,
  );
  assert.match(html, /portal:pmw/);
  assert.match(html, /ArrowLeft/);
  assert.match(html, /setPointerCapture/);
  assert.match(html, /MIN=300,CENTER=420,STEP=16/);
  for (const page of [newProjectPage(), loginPage()]) {
    assert.ok(!page.includes('pmsplit'));
    assert.ok(!page.includes('portal:pmw'));
  }
  const pm = pmPage({
    project: { id: 'alpha', title: 'A' },
    chat: { messages: [] },
    status: { running: false, elapsedSec: 0 },
    from: '/',
  });
  assert.ok(!pm.includes('pmsplit'));
  // script は文法として正しい
  for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g))
    assert.doesNotThrow(() => new Function(m[1]));
});

test('プロジェクトの上：名前・札の印・タブ。今のタブだけ aria-current', () => {
  const project = { id: 'alpha', title: 'A' };
  const head = projectHead(project, 'docs');
  assert.match(head, /<h1>A<\/h1><!--pill:alpha-->/);
  assert.match(head, /<a class="tab" href="\/projects\/alpha">概要<\/a>/);
  assert.match(
    head,
    /<a class="tab on" href="\/projects\/alpha\/docs" aria-current="page">資料<\/a>/,
  );
  assert.match(head, /<a class="tab" href="\/projects\/alpha\/wishes">要望<\/a>/);
  assert.equal((head.match(/aria-current/g) ?? []).length, 1);
  assert.ok(!projectHead(project).includes('aria-current'));
  // 画面ごとに今のタブが決まる
  const ask = { project: 'alpha', from: '/' };
  assert.match(
    projectPage(project, [], ask),
    /class="tab on" href="\/projects\/alpha" aria-current/,
  );
  assert.match(
    projectPage(project, [], ask, null, { tab: 'docs' }),
    /class="tab on" href="\/projects\/alpha\/docs" aria-current/,
  );
  assert.match(
    wishesPage({ project, wishes: [], task: null, records: [] }),
    /class="tab on" href="\/projects\/alpha\/wishes" aria-current/,
  );
});

test('右の PM：ask のある画面に、枠（幅 1000px 以上でだけ読み込む）を置く。無い画面には置かない', () => {
  const ask = { project: 'alpha', from: '/projects/alpha?x=1' };
  const html = projectPage({ id: 'alpha', title: 'A' }, [], ask);
  assert.match(
    html,
    /<aside class="pmdock"[^>]*><iframe title="PM との相談" data-src="\/projects\/alpha\/pm\?from=%2Fprojects%2Falpha%3Fx%3D1&amp;embed=1"><\/iframe><\/aside>/,
  );
  assert.ok(!/<iframe[^>]* src=/.test(html)); // src は、幅が足りるときだけ script が付ける
  assert.match(html, /min-width:1000px/);
  assert.match(html, /<body class="app">/);
  assert.match(
    homePage({ project: 'portal', from: '/' }),
    /data-src="\/projects\/portal\/pm\?from=%2F&amp;embed=1"/,
  );
  for (const page of [newProjectPage(), loginPage(), notFoundPage()]) {
    assert.ok(!page.includes('pmdock'));
  }
  assert.match(newProjectPage(), /<body class="app nodock">/);
  assert.match(loginPage(), /<body class="guest">/);
  assert.ok(!layout({ title: 't', body: '' }).includes('<iframe'));
});

test('資料の画面（PC）：一覧と、選んだ資料。HTML は枠、Markdown はその場。選べなければ概要→先頭', () => {
  const project = { id: 'alpha', title: 'A' };
  const docs = [
    { name: 'a.html', mtime: new Date(2026, 0, 1) },
    { name: 'note.md', mtime: new Date(2026, 0, 2) },
    { name: 'overview.html', mtime: new Date(2026, 0, 3) },
  ];
  assert.equal(pickDoc(docs, 'note.md').name, 'note.md');
  assert.equal(pickDoc(docs, 'nope').name, 'overview.html');
  assert.equal(pickDoc(docs.slice(0, 2), '').name, 'a.html');
  assert.equal(pickDoc([], ''), undefined);
  const ask = { project: 'alpha', from: '/projects/alpha/docs' };
  const html = projectPage(project, docs, ask, null, { tab: 'docs', doc: 'a.html' });
  const pane = /<section class="pcdocs">[\s\S]*<\/section>/.exec(html)[0];
  assert.match(
    pane,
    /<a class="on" href="\/projects\/alpha\/docs\?doc=a\.html" aria-current="page">/,
  );
  assert.match(pane, /<a href="\/projects\/alpha\/docs\?doc=note\.md">/);
  assert.match(
    pane,
    /<iframe class="docframe" title="a\.html" data-src="\/p\/alpha\/docs\/a\.html">/,
  );
  assert.match(
    pane,
    /href="\/p\/alpha\/docs\/a\.html" target="_blank" rel="noopener">別の窓で開く/,
  );
  const md = projectPage(project, docs, ask, null, {
    tab: 'docs',
    doc: 'note.md',
    mdText: '# 見出し <b>',
  });
  assert.match(md, /<div class="docview"><h3>note\.md<\/h3><pre[^>]*># 見出し &lt;b&gt;<\/pre>/);
  assert.ok(!/<section class="pcdocs">[\s\S]*<iframe class="docframe"/.test(md));
  assert.match(projectPage(project, [], ask, null, { tab: 'docs' }), /資料はまだありません/);
  // 概要のタブには、一覧と枠は出ない
  assert.ok(!projectPage(project, docs, ask).includes('class="pcdocs"'));
});

test('トップ・一覧：プロジェクトの札（状態・資料の数・最終更新）を同じ形で出す', () => {
  const projects = [
    { id: 'portal', title: 'ポータル', docCount: 2, updated: new Date(2026, 11, 1, 9, 5) },
    { id: 'alpha', title: 'A', docCount: 0, updated: null },
  ];
  const live = { project: 'alpha', state: 'fixing', active: true };
  const ask = { project: 'portal', from: '/' };
  for (const html of [homePage(ask, projects, live), projectsPage(projects, ask, live)]) {
    assert.match(
      html,
      /<h3><a href="\/projects\/portal">ポータル<\/a><\/h3><span class="pill p-n pc">作業なし<\/span>/,
    );
    assert.match(
      html,
      /<h3><a href="\/projects\/alpha">A<\/a><\/h3><span class="pill p-b">作業中<\/span>/,
    );
    assert.match(html, /資料 2 件 ／ 最終更新 2026-12-01 09:05/);
  }
  assert.match(homePage(ask, projects), /class="pchome"[\s\S]*使う（本番ポータル）は準備中/);
  assert.match(homePage(ask), /class="hero"/); // スマホ用の 2 つの入口は残す
});

test('PM の埋め込み：帯・左の列・見出しがなく、送信と作業の札の POST も埋め込みのまま、リンクは上の窓', () => {
  const project = { id: 'alpha', title: 'A' };
  const chat = {
    messages: [
      { role: 'pm', text: 'docs/design.html を見て' },
      { role: 'pm', kind: 'request', text: '直す' },
    ],
    doneTaskIds: new Set(),
  };
  const task = {
    id: 't1',
    project: 'alpha',
    state: 'trial',
    label: '試作',
    active: true,
    instruction: 'x',
    log: [],
    elapsedSec: 0,
    canReflect: true,
    canCancel: true,
    trialUrl: 'http://h:1/',
  };
  const html = pmPage({
    project,
    chat,
    status: { running: true, elapsedSec: 3 },
    from: '/projects/alpha/docs',
    task,
    embed: true,
  });
  assert.match(html, /<body class="embed">/);
  assert.match(html, /<base target="_top">/);
  for (const bad of [
    'class="top"',
    'class="side"',
    'class="crumb"',
    'askbar',
    'class="phead"',
    '<h1',
  ]) {
    assert.ok(!html.includes(bad), bad);
  }
  assert.match(
    html,
    /<form class="chatform" method="post" action="\/projects\/alpha\/pm\?embed=1" target="_self"/,
  );
  assert.match(html, /action="\/projects\/alpha\/pm\/cancel\?embed=1" target="_self"/);
  assert.match(html, /action="\/projects\/alpha\/pm\/request\?embed=1" target="_self"/);
  assert.match(html, /action="\/projects\/alpha\/pm\/wish\?embed=1"/);
  assert.match(html, /action="\/projects\/alpha\/pm\/reject\?embed=1"/);
  assert.match(html, /action="\/projects\/alpha\/task\/t1\/reflect\?embed=1" target="_self"/);
  assert.match(html, /action="\/projects\/alpha\/task\/t1\/cancel\?embed=1"/);
  // 資料へのリンクは、真ん中の「資料」タブ。試作は別の窓
  assert.match(html, /<a href="\/projects\/alpha\/docs\?doc=design\.html">docs\/design\.html<\/a>/);
  assert.match(html, /target="_blank" rel="noopener">試作を開く/);
  // 見ている画面（from）は、送信の hidden に入る
  assert.match(html, /name="from" value="\/projects\/alpha\/docs"/);
  // 普通の形は今までどおり（?embed が付かない）
  const plain = pmPage({
    project,
    chat,
    status: { running: false, elapsedSec: 0 },
    from: '/',
    task,
  });
  assert.ok(!/(action|href)="[^"]*embed=1/.test(plain));
  assert.match(plain, /href="\/p\/alpha\/docs\/design\.html"/);
  assert.match(plain, /<h1>PM との相談<\/h1>/);
  assert.equal(pmLink('a', '/x', true), '/projects/a/pm?from=%2Fx&embed=1');
  assert.equal(pmLink('a', '', true), '/projects/a/pm?embed=1');
  assert.equal(pmLink('a', ''), '/projects/a/pm');
});

test('ログイン画面は、枠の中に出たら上の窓ごとログインへ移す', () => {
  assert.match(
    loginPage(),
    /window\.top!==window\.self\)window\.top\.location\.href=location\.href/,
  );
});

test('左の列：相談の画面でもプロジェクトの印、要望の画面も今のプロジェクト', () => {
  const project = { id: 'alpha', title: 'A' };
  const pm = pmPage({
    project,
    chat: { messages: [] },
    status: { running: false, elapsedSec: 0 },
    from: '/projects/alpha/wishes',
  });
  assert.match(pm, /<!--sideprojects:alpha-->/);
  assert.match(pm, /<main id="main" class="pm">/);
  assert.equal((pm.match(/id="taskbox"/g) ?? []).length, 1);
  assert.ok(!pm.includes('pmdock')); // 直接開いたときは、右の PM の区画を出さない
  const wishes = wishesPage({ project, wishes: [], task: null, records: [] });
  assert.match(wishes, /<!--sideprojects:alpha-->/);
  assert.match(wishes, /class="cols"/);
});

test('ログイン画面には左の案内もメーターも出ない', () => {
  const html = loginPage();
  assert.ok(!html.includes('class="side"'));
  assert.ok(!html.includes('<!--usage-->'));
  assert.match(html, /<body class="guest">/);
});
