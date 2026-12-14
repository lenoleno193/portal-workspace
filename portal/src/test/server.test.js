import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { makeEnv, startServer, request, login, postLogin } from './helper.js';

async function withServer(fn, prepare) {
  const env = await makeEnv();
  if (prepare) await prepare(env);
  const srv = await startServer({ repoDir: env.repoDir, dataDir: env.dataDir });
  try {
    await fn(srv.port, env);
  } finally {
    await srv.close();
    await env.cleanup();
  }
}

test('/health はログインなしで 200 と ok', () =>
  withServer(async (port) => {
    const res = await request(port, { path: '/health' });
    assert.equal(res.status, 200);
    assert.equal(res.text, 'ok');
  }));

test('style.css はログイン画面でも使うので、ログインなしで返す', () =>
  withServer(async (port) => {
    const res = await request(port, { path: '/style.css' });
    assert.equal(res.status, 200);
  }));

test('ログインしていないと、どのページもログイン画面へ回す', () =>
  withServer(async (port) => {
    for (const p of [
      '/',
      '/projects',
      '/projects/alpha',
      '/p/alpha/docs/overview.html',
      '/nothing',
    ]) {
      const res = await request(port, { path: p });
      assert.equal(res.status, 302, p);
      assert.equal(res.headers.location, '/login', p);
    }
  }));

test('ログインするとトップが見え、ログアウトでまた回される', () =>
  withServer(async (port) => {
    const cookie = await login(port);
    const home = await request(port, { path: '/', headers: { Cookie: cookie } });
    assert.equal(home.status, 200);
    assert.match(home.text, /準備中（第 2 段）/);
    assert.match(home.text, /別の URL です（まだありません）/);
    const out = await request(port, {
      method: 'POST',
      path: '/logout',
      headers: { Cookie: cookie, Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(out.status, 302);
    const after = await request(port, { path: '/', headers: { Cookie: cookie } });
    assert.equal(after.status, 302);
  }));

test('POST は Origin が違う・無いと 403', () =>
  withServer(async (port) => {
    const cookie = await login(port);
    const bad = await request(port, {
      method: 'POST',
      path: '/logout',
      headers: { Cookie: cookie, Origin: 'http://evil.example' },
    });
    assert.equal(bad.status, 403);
    const none = await request(port, {
      method: 'POST',
      path: '/logout',
      headers: { Cookie: cookie },
    });
    assert.equal(none.status, 403);
    const loginBad = await postLogin(port, 'admin', 'test-password-1');
    assert.equal(loginBad.status, 302);
  }));

test('プロジェクト一覧：ポータルと projects/ の下のフォルダが出る（.gitkeep は除く）', () =>
  withServer(async (port) => {
    const cookie = await login(port);
    const res = await request(port, { path: '/projects', headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    assert.match(res.text, />ポータル</);
    assert.match(res.text, />alpha</);
    assert.ok(!res.text.includes('gitkeep'));
    assert.match(res.text, /資料 2 件/);
    assert.match(res.text, /資料 1 件/);
  }));

test('プロジェクトの画面：資料の一覧と概要へのリンク', () =>
  withServer(async (port) => {
    const cookie = await login(port);
    const res = await request(port, { path: '/projects/alpha', headers: { Cookie: cookie } });
    assert.match(res.text, /\/p\/alpha\/docs\/overview\.html/);
    assert.match(res.text, /note\.md/);
    const portal = await request(port, { path: '/projects/portal', headers: { Cookie: cookie } });
    assert.match(portal.text, /まだありません/); // 概要が無い
    const bad = await request(port, { path: '/projects/no%20such', headers: { Cookie: cookie } });
    assert.equal(bad.status, 404);
  }));

test('資料：html はそのまま、md は <pre> で表示（記号は無害化）', () =>
  withServer(async (port) => {
    const cookie = await login(port);
    const html = await request(port, {
      path: '/p/alpha/docs/overview.html',
      headers: { Cookie: cookie },
    });
    assert.equal(html.status, 200);
    assert.equal(html.text, '<p>概要</p>');
    const md = await request(port, { path: '/p/alpha/docs/note.md', headers: { Cookie: cookie } });
    assert.equal(md.status, 200);
    assert.match(md.text, /<pre[^>]*># メモ &lt;b&gt;/);
  }));

test('資料：フォルダの外に出るパスは必ず 404', () =>
  withServer(async (port) => {
    const cookie = await login(port);
    const paths = [
      '/p/alpha/docs/../secret.txt',
      '/p/alpha/docs/%2e%2e/secret.txt',
      '/p/alpha/docs/%2E%2E%2Fsecret.txt',
      '/p/alpha/docs/..%2fsecret.txt',
      '/p/alpha/docs/..%5csecret.txt',
      '/p/alpha/docs//etc/passwd',
      '/p/alpha/docs/%2Fetc%2Fpasswd',
      '/p/alpha/docs/C:/Windows/win.ini',
      '/p/alpha/docs/%00',
      '/p/alpha/docs/%zz',
      '/p/..%2fportal/docs/design.html',
      '/p/.%2e/docs/x',
      '/p/alpha/docs/',
      '/p/alpha/docs/nothing.html',
    ];
    for (const p of paths) {
      const res = await request(port, { path: p, headers: { Cookie: cookie } });
      assert.equal(res.status, 404, p);
    }
  }));

test('資料：docs/ の外を指すシンボリックリンクは 404', () =>
  withServer(
    async (port) => {
      const cookie = await login(port);
      for (const p of ['/p/alpha/docs/link.html', '/p/alpha/docs/linkdir/out.html']) {
        const res = await request(port, { path: p, headers: { Cookie: cookie } });
        assert.equal(res.status, 404, p);
      }
      const ok = await request(port, {
        path: '/p/alpha/docs/overview.html',
        headers: { Cookie: cookie },
      });
      assert.equal(ok.status, 200);
    },
    async (env) => {
      const outDir = path.join(env.root, 'outside');
      await mkdir(outDir);
      await writeFile(path.join(outDir, 'out.html'), '外');
      const docs = path.join(env.repoDir, 'projects', 'alpha', 'docs');
      // Windows ではファイルのリンクに権限が要るため、フォルダはジャンクションで作る
      await symlink(outDir, path.join(docs, 'linkdir'), 'junction');
      try {
        await symlink(path.join(outDir, 'out.html'), path.join(docs, 'link.html'));
      } catch {
        // ファイルのリンクを作れない環境では、フォルダのほうだけで確かめる
      }
    },
  ));

test('ログインの印の名前は番号ごとに分ける（本番と試作で上書きし合わない）', async () => {
  const { cookieNameFor } = await import('../app.js');
  assert.equal(cookieNameFor('8800'), 'portal_sid_8800');
  assert.equal(cookieNameFor('8801'), 'portal_sid_8801');
  assert.notEqual(cookieNameFor('8800'), cookieNameFor('8801'));
  assert.equal(cookieNameFor(undefined), 'portal_sid_8800');
});
