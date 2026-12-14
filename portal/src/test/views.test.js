import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esc, linkDocs, pmPage } from '../views.js';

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
