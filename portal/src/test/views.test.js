import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatHtml, esc, linkDocs, markdownHtml, pmPage, taskPlacement } from '../views.js';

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

test('進んでいる作業は会話の下、終わった作業は会話の上の閉じた枠に置く', () => {
  const run = taskPlacement(sampleTask(true, '試作で確認待ち'), { from: '' });
  assert.match(run.activeHtml, /本番に反映/);
  assert.equal(run.doneHtml, '');
  const fin = taskPlacement(sampleTask(false, '反映した'), { from: '' });
  assert.equal(fin.activeHtml, '');
  assert.match(fin.doneHtml, /^<details class="prevtask"><summary>前の作業：反映した<\/summary>/);
  assert.ok(!fin.doneHtml.includes('<details open'));
  assert.deepEqual(taskPlacement(null, { from: '' }), { activeHtml: '', doneHtml: '' });
});

test('相談の画面では、終わった作業の枠が会話の前、進んでいる作業の札が会話の後ろに来る', () => {
  const page = (task) =>
    pmPage({
      project: { id: 'portal', title: 'ポータル' },
      chat: { messages: [] },
      status: { running: false, elapsedSec: 0 },
      from: '',
      task,
    });
  const fin = page(sampleTask(false, '失敗'));
  assert.ok(fin.indexOf('前の作業：失敗') < fin.indexOf('id="chat"'));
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

test('終わってすぐ（10 分以内）は、画面の下にも結果を 1 行で出す', () => {
  const just = {
    ...sampleTask(false, '反映した'),
    finishedAgoSec: 30,
    result: '本番に反映しました',
  };
  const p = taskPlacement(just, { from: '' });
  assert.match(p.activeHtml, /作業が終わりました：反映した（本番に反映しました）/);
  assert.match(p.activeHtml, /class="taskdone ok"/);
  assert.match(p.doneHtml, /前の作業：反映した/);
  const old = { ...just, finishedAgoSec: 11 * 60 };
  assert.equal(taskPlacement(old, { from: '' }).activeHtml, '');
  const ng = { ...just, state: 'failed', label: '失敗', result: '変更がありませんでした' };
  assert.match(taskPlacement(ng, { from: '' }).activeHtml, /class="taskdone ng"/);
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
