import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esc, linkDocs } from '../views.js';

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
