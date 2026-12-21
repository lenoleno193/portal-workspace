import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAppServer, ensureDataDir } from '../app.js';
import { createLoginChecker, pickCookie } from '../portal-login.js';

const COOKIE = 'portal_sid_8800';

const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = (server) => new Promise((resolve) => server.close(resolve));

// 偽のポータル：Cookie が portal_sid_8800=good なら 204、そうでなければ 401
async function fakePortal() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie });
    if (req.url !== '/api/session') {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(req.headers.cookie === `${COOKIE}=good` ? 204 : 401);
    res.end();
  });
  const port = await listen(server);
  return { port, seen, server, close: () => close(server) };
}

async function withApp(fn, { portalUp = true } = {}) {
  const portal = await fakePortal();
  const portalPort = portal.port;
  if (!portalUp) await portal.close();
  const app = createAppServer({
    title: 'テスト',
    portalUrl: `http://127.0.0.1:${portalPort}`,
    portalPort,
    cookieName: COOKIE,
  });
  const port = await listen(app);
  const get = (p, headers = {}) =>
    new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path: p, headers }, (res) => {
          let text = '';
          res.on('data', (c) => (text += c));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        })
        .on('error', reject);
    });
  const send = (method, p, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on('error', reject);
      req.end();
    });
  try {
    await fn({ get, send, port, portal, portalPort });
  } finally {
    await close(app);
    if (portalUp) await portal.close();
  }
}

test('/health はログインなしで ok を返す', () =>
  withApp(async ({ get, portal }) => {
    const r = await get('/health');
    assert.equal(r.status, 200);
    assert.equal(r.text, 'ok');
    assert.equal(portal.seen.length, 0);
  }));

test('未ログインのページは、見ているホスト名のままポータルの番号の /login へ 302', () =>
  withApp(async ({ get, portalPort }) => {
    const r = await get('/', { Host: 'pi.local:8810' });
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, `http://pi.local:${portalPort}/login`);
    assert.equal(r.headers['cache-control'], 'no-store');
    const bad = await get('/', { Host: 'pi.local:8810', Cookie: `${COOKIE}=bad` });
    assert.equal(bad.status, 302);
    const v6 = await get('/', { Host: '[::1]:8810' });
    assert.equal(v6.headers.location, `http://[::1]:${portalPort}/login`);
  }));

test('未ログインの API 風（/api/）は 401。リダイレクトしない', () =>
  withApp(async ({ get }) => {
    const r = await get('/api/data', { Cookie: `${COOKIE}=bad` });
    assert.equal(r.status, 401);
    assert.ok(!r.headers.location);
  }));

test('メニューは 6 項目で、6 つの画面すべてが開ける', () =>
  withApp(async ({ get }) => {
    const names = ['ホーム', '予約', '採血', '医療費', '画像アップロード', 'テンプレート'];
    const paths = ['/', '/appointments', '/labs', '/costs', '/uploads', '/templates'];
    for (const [i, p] of paths.entries()) {
      const r = await get(p, { Cookie: `${COOKIE}=good` });
      assert.equal(r.status, 200, p);
      assert.match(r.text, new RegExp(`<h1>${names[i]}</h1>`));
      assert.match(r.text, /準備中/);
      for (const [j, n] of names.entries()) assert.ok(r.text.includes(`href="${paths[j]}"`), n);
      assert.match(r.text, new RegExp(`href="${p}" aria-current="page"`));
    }
  }));

test('ログイン済みなら画面が出る。守りの見出しも付く', () =>
  withApp(async ({ get, portal }) => {
    const r = await get('/', { Cookie: `other=1; ${COOKIE}=good` });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /text\/html/);
    assert.match(r.text, /<h1>ホーム<\/h1>/);
    assert.match(r.text, /準備中/);
    assert.match(r.text, /name="viewport"/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.match(r.headers['content-security-policy'], /default-src 'self'/);
    // ポータルに送るのは、印だけ（ほかの cookie は送らない）
    assert.deepEqual(portal.seen.at(-1), { url: '/api/session', cookie: `${COOKIE}=good` });
  }));

test('成功は 30 秒だけ覚える：続けて開いてもポータルへは 1 回だけ', () =>
  withApp(async ({ get, portal }) => {
    for (let i = 0; i < 3; i++) await get('/', { Cookie: `${COOKIE}=good` });
    assert.equal(portal.seen.length, 1);
  }));

test('ポータルが止まっていたら、未ログイン扱い（閉じる側）', () =>
  withApp(
    async ({ get }) => {
      const r = await get('/', { Cookie: `${COOKIE}=good` });
      assert.equal(r.status, 302);
      const api = await get('/api/x', { Cookie: `${COOKIE}=good` });
      assert.equal(api.status, 401);
    },
    { portalUp: false },
  ));

test('書き込み：Origin が自分の Host と一致するときだけ。無い・違うは 403', () =>
  withApp(async ({ send, port }) => {
    const login = { Cookie: `${COOKIE}=good` };
    const host = `127.0.0.1:${port}`;
    const ok = await send('POST', '/api/ping', { ...login, Host: host, Origin: `http://${host}` });
    assert.equal(ok.status, 200);
    const none = await send('POST', '/api/ping', { ...login, Host: host });
    assert.equal(none.status, 403);
    const other = await send('POST', '/api/ping', {
      ...login,
      Host: host,
      Origin: 'http://evil.example',
    });
    assert.equal(other.status, 403);
    const junk = await send('POST', '/api/ping', { ...login, Host: host, Origin: 'not a url' });
    assert.equal(junk.status, 403);
    // Origin が合っていても、未ログインなら通らない
    const anon = await send('POST', '/api/ping', { Host: host, Origin: `http://${host}` });
    assert.equal(anon.status, 401);
    for (const m of ['PUT', 'DELETE', 'PATCH']) {
      const r = await send(m, '/api/ping', { ...login, Host: host });
      assert.equal(r.status, 403, m);
    }
  }));

test('変な Host は 400（/health は除く）', () =>
  withApp(async ({ get }) => {
    for (const host of ['a b', 'x"><script>', 'a/b', 'host:99999999']) {
      const r = await get('/', { Host: host, Cookie: `${COOKIE}=good` });
      assert.equal(r.status, 400, host);
    }
  }));

test('ない場所は 404（ログイン後）', () =>
  withApp(async ({ get }) => {
    const r = await get('/nothing', { Cookie: `${COOKIE}=good` });
    assert.equal(r.status, 404);
  }));

test('pickCookie：印だけを取り出す。形が変なものは使わない', () => {
  assert.equal(pickCookie('a=1; portal_sid_8800=abc123; b=2', 'portal_sid_8800'), 'abc123');
  assert.equal(pickCookie('a=1', 'portal_sid_8800'), null);
  assert.equal(pickCookie(undefined, 'x'), null);
  assert.equal(pickCookie('x=a b', 'x'), null);
  assert.equal(pickCookie(`x=${'a'.repeat(201)}`, 'x'), null);
});

test('ログイン確認：例外・204 以外・時間切れは未ログイン。覚える数に上限がある', async () => {
  let calls = 0;
  let mode = 'ok';
  const clock = { t: 0 };
  const fetchImpl = async () => {
    calls++;
    if (mode === 'throw') throw new Error('down');
    return { status: mode === 'ok' ? 204 : 302 };
  };
  const check = createLoginChecker({
    portalUrl: 'http://127.0.0.1:1',
    cookieName: 'c',
    fetchImpl,
    now: () => clock.t,
    maxCache: 3,
  });
  assert.equal(await check('c=a1'), true);
  assert.equal(await check('c=a1'), true);
  assert.equal(calls, 1);
  clock.t = 30001; // 30 秒を過ぎたら取り直す
  assert.equal(await check('c=a1'), true);
  assert.equal(calls, 2);
  for (const v of ['b1', 'b2', 'b3', 'b4']) await check(`c=${v}`);
  calls = 0;
  assert.equal(await check('c=a1'), true); // 上限で押し出された分は取り直す
  assert.equal(calls, 1);
  mode = 'throw';
  assert.equal(await check('c=zz'), false);
  mode = 'redirect';
  assert.equal(await check('c=zz2'), false);
  assert.equal(await check(undefined), false);
});

test('データの置き場：なければ作り、権限は 700（Windows では確かめない）', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'app-data-'));
  try {
    const dir = path.join(root, 'a', 'b');
    await ensureDataDir(dir);
    const st = await stat(dir);
    assert.ok(st.isDirectory());
    if (process.platform !== 'win32') assert.equal(st.mode & 0o777, 0o700);
    await ensureDataDir(dir); // 2 回目も平気
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
