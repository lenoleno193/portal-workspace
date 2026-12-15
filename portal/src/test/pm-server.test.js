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
  withPm(async ({ get }) => {
    const home = await get('/');
    assert.match(home.text, /class="askbar"/);
    assert.match(home.text, /class="askbar"[\s\S]*class="btn pm"[^>]*>PM に相談/);
    assert.ok(!home.text.includes('いま見ている画面'));
    assert.match(home.text, /href="\/projects\/portal\/pm\?from=%2F"/);
    const list = await get('/projects');
    assert.match(list.text, /\/projects\/portal\/pm\?from=%2Fprojects/);
    const proj = await get('/projects/alpha');
    assert.match(proj.text, /class="askbar"/);
    assert.match(proj.text, /\/projects\/alpha\/pm\?from=%2Fprojects%2Falpha/);
    assert.match(proj.text, /6\. PM との相談[\s\S]*PM と話す/);
    const md = await get('/p/alpha/docs/note.md');
    assert.match(md.text, /class="askbar"/);
    assert.match(md.text, /\/projects\/alpha\/pm\?from=%2Fp%2Falpha%2Fdocs%2Fnote\.md/);
    assert.match(
      md.text,
      /class="fixtop"[\s\S]*class="crumb"[\s\S]*作る[\s\S]*note\.md[\s\S]*class="links"[\s\S]*← プロジェクトへ戻る/,
    );
    const wishes = await get('/projects/alpha/wishes');
    assert.match(wishes.text, /class="askbar"/);
    assert.match(
      wishes.text,
      /class="fixtop"[\s\S]*class="crumb"[\s\S]*要望と作業の記録[\s\S]*class="links"[\s\S]*← プロジェクトへ戻る/,
    );
    assert.match(
      proj.text,
      /class="links"[\s\S]*href="#docs">資料[\s\S]*要望と作業の記録[\s\S]*<main>/,
    );
    assert.match(proj.text, /id="docs"/);
    assert.match(list.text, /class="links"[^>]*><a href="\/projects\/new">＋ 新しいプロジェクト/);
    const fresh = await get('/projects/new');
    assert.match(fresh.text, /class="fixtop"[\s\S]*class="crumb"/);
    assert.ok(!fresh.text.includes('class="askbar"'));
    const html = await get('/p/alpha/docs/overview.html');
    assert.ok(!html.text.includes('askbar'));
    const pmPage = await get('/projects/alpha/pm');
    assert.ok(!pmPage.text.includes('class="askbar"'));
    assert.match(
      pmPage.text,
      /class="fixtop"[\s\S]*class="crumb"[\s\S]*戻る[\s\S]*要望と作業の記録[\s\S]*<main>/,
    );
    assert.ok(!pmPage.text.includes('pmbar'));
  }));
