import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, startServer, request, login } from './helper.js';

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');

async function withPm(fn, mode = 'ok') {
  const env = await makeEnv();
  const g = (...a) => execFileSync('git', a, { cwd: env.repoDir });
  g('init', '-q');
  g('config', 'user.name', 't');
  g('config', 'user.email', 't@example.com');
  g('add', '-A');
  g('commit', '-q', '-m', 'x');
  const srv = await startServer({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    claudeBin: fake,
    push: false,
    pmEnv: { ...process.env, FAKE_MODE: mode },
  });
  const cookie = await login(srv.port);
  const get = (p) => request(srv.port, { path: p, headers: { Cookie: cookie } });
  const post = (p, fields, origin = `http://127.0.0.1:${srv.port}`) => {
    const body = new URLSearchParams(fields).toString();
    return request(srv.port, {
      method: 'POST',
      path: p,
      headers: {
        Cookie: cookie,
        Origin: origin,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
      },
      body,
    });
  };
  try {
    await fn({ srv, env, get, post, cookie });
  } finally {
    await srv.close();
    await env.cleanup();
  }
}

test('PM の道は、ログインしていないとログイン画面へ回す', () =>
  withPm(async ({ srv }) => {
    for (const p of ['/projects/alpha/pm', '/projects/alpha/pm/status']) {
      const res = await request(srv.port, { path: p });
      assert.equal(res.status, 302, p);
      assert.equal(res.headers.location, '/login', p);
    }
    const post = await request(srv.port, {
      method: 'POST',
      path: '/projects/alpha/pm',
      headers: { Origin: `http://127.0.0.1:${srv.port}` },
    });
    assert.equal(post.status, 302);
  }));

test('POST は Origin が違うと 403。無いプロジェクトは 404', () =>
  withPm(async ({ post, get }) => {
    assert.equal(
      (await post('/projects/alpha/pm', { text: 'a' }, 'http://evil.example')).status,
      403,
    );
    assert.equal((await post('/projects/alpha/pm/cancel', {}, 'http://evil.example')).status, 403);
    assert.equal((await post('/projects/nothing/pm', { text: 'a' })).status, 404);
    assert.equal((await get('/projects/nothing/pm')).status, 404);
    assert.equal((await get('/projects/nothing/pm/status')).status, 404);
    assert.equal((await get('/projects/alpha/pm/other')).status, 404);
  }));

test('送信 → 状態 → 返事の表示まで通る', () =>
  withPm(async ({ post, get }) => {
    const page = await get('/projects/alpha/pm?from=/projects/alpha');
    assert.equal(page.status, 200);
    assert.match(page.text, /いま見ている画面：\/projects\/alpha/);
    assert.match(page.text, /name="text"/);
    assert.match(page.text, /href="\/projects\/alpha"/); // 戻り先

    const sent = await post('/projects/alpha/pm', { text: 'こんにちは', from: '/projects/alpha' });
    assert.equal(sent.status, 302);
    assert.equal(sent.headers.location, '/projects/alpha/pm?from=%2Fprojects%2Falpha');

    let status;
    for (let i = 0; i < 100; i++) {
      status = JSON.parse((await get('/projects/alpha/pm/status')).text);
      if (!status.running && status.messages.length >= 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(status.running, false);
    assert.deepEqual(
      status.messages.map((m) => [m.role, m.text]),
      [
        ['you', 'こんにちは'],
        ['pm', '返事：こんにちは'],
      ],
    );
    const after = await get('/projects/alpha/pm');
    assert.match(after.text, /返事：こんにちは/);
  }));

test('動いている間は「考え中」。2 つ目は断り、中止で止まる', () =>
  withPm(async ({ post, get }) => {
    await post('/projects/alpha/pm', { text: '遅い' });
    const run = JSON.parse((await get('/projects/alpha/pm/status')).text);
    assert.equal(run.running, true);
    const page = await get('/projects/alpha/pm');
    assert.match(page.text, /考え中/);
    assert.match(page.text, /中止する/);
    assert.match(page.text, /http-equiv="refresh"/); // JS が無くても再読み込みで進む
    const busy = await post('/projects/alpha/pm', { text: '割り込み' });
    assert.equal(busy.status, 409);
    assert.match(busy.text, /前の返事を待っています/);
    assert.match(busy.text, /割り込み/); // 入れた文は残る

    const stop = await post('/projects/alpha/pm/cancel', {});
    assert.equal(stop.status, 302);
    let status;
    for (let i = 0; i < 100; i++) {
      status = JSON.parse((await get('/projects/alpha/pm/status')).text);
      if (!status.running) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(status.running, false);
    assert.equal(status.messages.at(-1).text, '中止しました。');
  }, 'slow'));

test('空の発言は何もせず戻る。長すぎる発言は断る。from は内側のパスだけ', () =>
  withPm(async ({ post, get }) => {
    const empty = await post('/projects/alpha/pm', { text: '  ' });
    assert.equal(empty.status, 302);
    const long = await post('/projects/alpha/pm', { text: 'あ'.repeat(4001) });
    assert.equal(long.status, 400);
    assert.match(long.text, /長すぎます/);
    const bad = await get('/projects/alpha/pm?from=' + encodeURIComponent('http://evil.example/x'));
    assert.match(bad.text, /（指定なし）/);
    const bad2 = await get('/projects/alpha/pm?from=' + encodeURIComponent('//evil.example'));
    assert.match(bad2.text, /（指定なし）/);
    const status = JSON.parse((await get('/projects/alpha/pm/status')).text);
    assert.equal(status.messages.length, 0);
  }));

test('「PM に相談」の帯：トップ・一覧・プロジェクトの画面にある。資料にはない', () =>
  withPm(async ({ srv, get }) => {
    const home = await get('/');
    assert.match(home.text, /class="askbar"/);
    assert.match(home.text, /class="askbar"[\s\S]*class="btn pm"[^>]*>PM相談</);
    assert.ok(!home.text.includes('いま見ている画面'));
    assert.match(home.text, /href="\/projects\/portal\/pm\?from=%2F"/);
    const list = await get('/projects');
    assert.match(list.text, /\/projects\/portal\/pm\?from=%2Fprojects/);
    const proj = await get('/projects/alpha');
    assert.match(proj.text, /class="askbar"/);
    assert.match(proj.text, /\/projects\/alpha\/pm\?from=%2Fprojects%2Falpha/);
    assert.match(proj.text, /aria-label="PM に相談（alpha）">PM相談</);
    assert.ok(!proj.text.includes('>PM相談（alpha'));
    assert.ok(!proj.text.includes('PM と話す'));
    assert.ok(!proj.text.includes('6. PM との相談'));
    assert.ok(!proj.text.includes('7. 要望と作業の記録'));
    const md = await get('/p/alpha/docs/note.md');
    assert.match(md.text, /class="askbar"/);
    assert.match(md.text, /\/projects\/alpha\/pm\?from=%2Fp%2Falpha%2Fdocs%2Fnote\.md/);
    assert.match(
      md.text,
      /class="fixtop"[\s\S]*class="crumb"[\s\S]*href="\/projects">作る[\s\S]*href="\/projects\/alpha">alpha[\s\S]*<span class="c">note\.md<\/span>[\s\S]*<main/,
    );
    assert.match(
      md.text,
      /<span class="btn sub on" aria-current="page" aria-label="資料">資料<\/span><a class="btn sub" href="\/projects\/alpha\/wishes" aria-label="要望と作業の記録">要望<\/a><a class="btn pm"[^>]*>PM相談<\/a>/,
    );
    const wishes = await get('/projects/alpha/wishes');
    assert.match(wishes.text, /class="askbar"/);
    assert.match(
      wishes.text,
      /class="crumb"[\s\S]*href="\/projects\/alpha">alpha<\/a>[\s\S]*<span class="c">要望と作業の記録<\/span>/,
    );
    assert.match(
      wishes.text,
      /<a class="btn sub" href="\/projects\/alpha#docs" aria-label="資料">資料<\/a><span class="btn sub on" aria-current="page" aria-label="要望と作業の記録">要望<\/span>/,
    );
    assert.ok(!wishes.text.includes('>PM に相談</a>'));
    assert.match(
      proj.text,
      /<a class="btn sub" href="#docs" aria-label="資料">資料<\/a><a class="btn sub" href="\/projects\/alpha\/wishes" aria-label="要望と作業の記録">要望<\/a>/,
    );
    assert.match(
      proj.text,
      /<span class="c">alpha<\/span>[\s\S]*<main id="main" class="withbar tab-project">/,
    );
    assert.match(proj.text, /id="docs"/);
    assert.match(
      list.text,
      /<a class="btn sub" href="\/projects\/new" aria-label="＋ 新しいプロジェクト">新規<\/a>/,
    );
    assert.ok(!list.text.includes('起こす</a>'));
    const fresh = await get('/projects/new');
    assert.match(
      fresh.text,
      /class="fixtop"[\s\S]*class="crumb"[\s\S]*<span class="c">起こす<\/span>/,
    );
    assert.ok(!fresh.text.includes('class="askbar"'));
    const html = await get('/p/alpha/docs/overview.html');
    assert.ok(!html.text.includes('askbar'));
    const loginPage = await request(srv.port, { path: '/login' });
    assert.ok(!loginPage.text.includes('class="askbar"'));
    assert.ok(!loginPage.text.includes('class="crumb"'));
    const pmPage = await get('/projects/alpha/pm');
    assert.ok(!pmPage.text.includes('class="askbar"'));
    assert.match(
      pmPage.text,
      /class="crumb"[\s\S]*href="\/projects\/alpha">alpha<\/a>[\s\S]*PM との相談/,
    );
    assert.ok(!pmPage.text.includes('戻る'));
    assert.match(
      pmPage.text,
      /<nav class="crumb"><div class="in"><a class="btn sub sm end" href="\/projects\/alpha\/wishes" aria-label="要望と作業の記録">要望<\/a>/,
    );
    const fromWishes = await get(
      '/projects/alpha/pm?from=' + encodeURIComponent('/projects/alpha/wishes'),
    );
    assert.match(
      fromWishes.text,
      /<a class="c" href="\/projects\/alpha\/wishes">要望と作業の記録<\/a><span class="sep"> ＞ <\/span><span class="c">PM との相談<\/span>/,
    );
    assert.ok(!pmPage.text.includes('pmbar'));
  }));

test('資料の画面（PC のタブ）：選んだ資料を出す。HTML は枠、Markdown はその場。無い名前は概要へ', () =>
  withPm(async ({ get }) => {
    const def = await get('/projects/alpha/docs');
    assert.equal(def.status, 200);
    assert.match(def.text, /<main id="main" class="withbar tab-docs">/);
    assert.match(
      def.text,
      /<iframe class="docframe" title="overview\.html" data-src="\/p\/alpha\/docs\/overview\.html">/,
    );
    assert.match(def.text, /class="tab on" href="\/projects\/alpha\/docs" aria-current="page"/);
    // 右の PM は、見ている画面（資料の画面）を伝える枠
    assert.match(
      def.text,
      /data-src="\/projects\/alpha\/pm\?from=%2Fprojects%2Falpha%2Fdocs&amp;embed=1"/,
    );
    const md = await get('/projects/alpha/docs?doc=note.md');
    assert.match(md.text, /<h3>note\.md<\/h3><pre[^>]*># メモ &lt;b&gt;<\/pre>/);
    assert.ok(!md.text.includes('class="docframe"'));
    const odd = await get('/projects/alpha/docs?doc=' + encodeURIComponent('../secret.txt'));
    assert.match(odd.text, /data-src="\/p\/alpha\/docs\/overview\.html"/);
    assert.equal((await get('/projects/nothing/docs')).status, 404);
    // 資料の中身そのものは、今までどおり飾りなしで返す
    const raw = await get('/p/alpha/docs/overview.html');
    assert.equal(raw.text, '<p>概要</p>');
  }));

test('左の列：全画面にプロジェクトの一覧。今のプロジェクトを強調する。資料そのものと埋め込みには付けない', () =>
  withPm(async ({ get }) => {
    for (const p of [
      '/',
      '/projects',
      '/projects/alpha',
      '/projects/alpha/wishes',
      '/projects/alpha/pm',
    ]) {
      const res = await get(p);
      assert.match(
        res.text,
        /<ul class="pl"><li><a class="pj" href="\/projects\/portal" title=/,
        p,
      );
      assert.ok(!res.text.includes('<!--sideprojects'), p);
      assert.ok(!res.text.includes('<!--pill'), p);
    }
    const alpha = await get('/projects/alpha');
    assert.match(
      alpha.text,
      /<a class="pj on" href="\/projects\/alpha" title="alpha" aria-current="true">/,
    );
    const emb = await get('/projects/alpha/pm?embed=1&from=%2F');
    assert.ok(!emb.text.includes('class="pl"'));
    assert.ok(!emb.text.includes('id="usage"'));
  }));

test('PM の埋め込み（?embed=1）：画面・状態・送信・中止・札の POST のあとも、埋め込みの形のまま', () =>
  withPm(async ({ get, post }) => {
    const from = '/projects/alpha/docs?doc=note.md';
    const page = await get('/projects/alpha/pm?embed=1&from=' + encodeURIComponent(from));
    assert.equal(page.status, 200);
    assert.match(page.text, /<body class="embed">/);
    assert.match(page.text, /name="from" value="\/projects\/alpha\/docs\?doc=note\.md"/);
    assert.ok(!page.text.includes('class="top"'));
    // 送る：見ている画面（from）が PM に伝わり、戻り先も埋め込み
    const sent = await post('/projects/alpha/pm?embed=1', { text: 'こんにちは', from });
    assert.equal(sent.status, 302);
    assert.equal(
      sent.headers.location,
      `/projects/alpha/pm?from=${encodeURIComponent(from)}&embed=1`,
    );
    const status = async () => {
      const r = await get(
        '/projects/alpha/pm/status?embed=1&from=' + encodeURIComponent('/projects/alpha/docs'),
      );
      return JSON.parse(r.text);
    };
    for (let i = 0; i < 100 && (await status()).running; i++)
      await new Promise((r) => setTimeout(r, 100));
    const s = await status();
    assert.equal(s.messages.at(-1).role, 'pm');
    assert.ok(!s.chatHtml.includes('<!--'));
    // 長すぎ：埋め込みのまま、書いた文を残して断る
    const long = await post('/projects/alpha/pm?embed=1', { text: 'あ'.repeat(4001), from });
    assert.equal(long.status, 400);
    assert.match(long.text, /<body class="embed">/);
    assert.match(long.text, /長すぎます/);
    // 中止・要望・却下・依頼：戻り先／断りの画面も埋め込み
    const cancel = await post('/projects/alpha/pm/cancel?embed=1', { from });
    assert.equal(
      cancel.headers.location,
      `/projects/alpha/pm?from=${encodeURIComponent(from)}&embed=1`,
    );
    for (const act of ['wish', 'reject', 'request']) {
      const r = await post(`/projects/alpha/pm/${act}?embed=1`, { index: '99', from });
      assert.equal(r.status, 400, act);
      assert.match(r.text, /<body class="embed">/, act);
    }
    // 普通の形は、今までどおり
    const plain = await post('/projects/alpha/pm', { text: 'もういちど', from: '/projects/alpha' });
    assert.equal(plain.headers.location, '/projects/alpha/pm?from=%2Fprojects%2Falpha');
  }));

test('PC でトップ・一覧を開くと移すための script：サーバーの一覧の id だけを持つ', () =>
  withPm(async ({ get }) => {
    for (const p of ['/', '/projects']) {
      const res = await get(p);
      assert.equal(res.status, 200);
      assert.match(res.text, /var ids=\["portal","alpha"\];/, p);
      assert.match(res.text, /location\.replace\(/, p);
    }
    // プロジェクトの画面は、今のプロジェクトを覚える
    assert.match(
      (await get('/projects/alpha')).text,
      /localStorage\.setItem\('portal:lastProject',"alpha"\)/,
    );
    // 区切り線は、右の区画がある画面だけ
    assert.match((await get('/projects/alpha/wishes')).text, /id="pmsplit"/);
    assert.ok(!(await get('/projects/alpha/pm')).text.includes('id="pmsplit"'));
  }));
