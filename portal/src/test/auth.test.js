import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { makeEnv, startServer, request, postLogin, login } from './helper.js';
import {
  saveAuth,
  loadAuth,
  verifyLogin,
  LoginLimiter,
  SessionStore,
  authFilePath,
  authMark,
} from '../auth.js';

test('パスワードは保存でき、正しいときだけ照合に通る', async () => {
  const env = await makeEnv({ withAuth: false });
  try {
    assert.equal(await loadAuth(env.dataDir), null);
    await saveAuth(env.dataDir, 'admin', 'secret-pass-99');
    const auth = await loadAuth(env.dataDir);
    assert.equal(auth.username, 'admin');
    assert.match(auth.salt, /^[0-9a-f]+$/);
    assert.match(auth.hash, /^[0-9a-f]+$/);
    const raw = await readFile(authFilePath(env.dataDir), 'utf8');
    assert.ok(!raw.includes('secret-pass-99'), 'パスワードがそのまま入っていない');
    if (process.platform !== 'win32') {
      assert.equal((await stat(authFilePath(env.dataDir))).mode & 0o777, 0o600);
    }
    assert.equal(await verifyLogin(auth, 'admin', 'secret-pass-99'), true);
    assert.equal(await verifyLogin(auth, 'admin', 'wrong'), false);
    assert.equal(await verifyLogin(auth, 'other', 'secret-pass-99'), false);
  } finally {
    await env.cleanup();
  }
});

test('5 回続けて間違えると 30 秒待たされ、時間が過ぎると戻る', () => {
  let t = 1000;
  const limiter = new LoginLimiter(() => t);
  for (let i = 0; i < 4; i++) limiter.failed();
  assert.equal(limiter.waitSeconds(), 0);
  limiter.failed();
  assert.equal(limiter.waitSeconds(), 30);
  t += 10_000;
  assert.equal(limiter.waitSeconds(), 20);
  t += 20_000;
  assert.equal(limiter.waitSeconds(), 0);
});

test('成功すると間違いの回数がリセットされる', () => {
  const limiter = new LoginLimiter(() => 0);
  for (let i = 0; i < 4; i++) limiter.failed();
  limiter.succeeded();
  limiter.failed();
  assert.equal(limiter.waitSeconds(), 0);
});

test('セッションは 7 日で切れ、ログアウトで消える', () => {
  let t = 0;
  const store = new SessionStore(() => t);
  const id = store.create();
  assert.equal(store.isValid(id), true);
  assert.equal(store.isValid('でたらめ'), false);
  t += 7 * 24 * 60 * 60 * 1000 - 1;
  assert.equal(store.isValid(id), true);
  t += 1;
  assert.equal(store.isValid(id), false);
  const id2 = store.create();
  store.destroy(id2);
  assert.equal(store.isValid(id2), false);
});

test('セッションは保存され、新しい SessionStore（同じ場所）で読み直すと有効。ID そのものは入らない', async () => {
  const env = await makeEnv({ withAuth: false });
  try {
    let t = 0;
    const store = new SessionStore(() => t, { dir: env.dataDir });
    await store.ready();
    const id = store.create('m1');
    const gone = store.create('m1');
    store.destroy(gone);
    await store.saved();
    const raw = await readFile(path.join(env.dataDir, 'sessions.json'), 'utf8');
    assert.ok(!raw.includes(id), 'ID がそのまま入っていない');
    assert.ok(!raw.includes(gone));
    if (process.platform !== 'win32') {
      assert.equal((await stat(path.join(env.dataDir, 'sessions.json'))).mode & 0o777, 0o600);
    }

    const again = new SessionStore(() => t, { dir: env.dataDir });
    await again.ready();
    assert.equal(again.isValid(id, 'm1'), true);
    assert.equal(again.isValid(gone, 'm1'), false);
    assert.equal(again.isValid(id, 'm2'), false, '印が違えば無効（パスワードが変わった）');
    assert.equal(again.isValid(id, 'm1'), false, '無効にしたものは戻らない');

    const third = new SessionStore(() => t, { dir: env.dataDir });
    const id3 = third.create('m1');
    await third.saved();
    t += 7 * 24 * 60 * 60 * 1000;
    const late = new SessionStore(() => t, { dir: env.dataDir });
    await late.ready();
    assert.equal(late.isValid(id3, 'm1'), false, '期限切れは読み直しても無効');

    const out = new SessionStore(() => 0, { dir: env.dataDir });
    await out.ready();
    const id4 = out.create();
    out.destroy(id4);
    await out.saved();
    const after = new SessionStore(() => 0, { dir: env.dataDir });
    await after.ready();
    assert.equal(after.isValid(id4), false, 'ログアウトで消える');
  } finally {
    await env.cleanup();
  }
});

test('auth.json のパスワードを変えると、前のセッションは無効になる', async () => {
  const env = await makeEnv();
  const srv = await startServer({ repoDir: env.repoDir, dataDir: env.dataDir });
  try {
    const cookie = await login(srv.port);
    assert.equal((await request(srv.port, { path: '/', headers: { Cookie: cookie } })).status, 200);
    await saveAuth(env.dataDir, 'admin', 'changed-pass-77');
    const res = await request(srv.port, { path: '/', headers: { Cookie: cookie } });
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/login');
    assert.notEqual(authMark(await loadAuth(env.dataDir)), '');
  } finally {
    await srv.close();
    await env.cleanup();
  }
});

test('画面：ポータルを止めて同じ場所で作り直しても、同じ Cookie で入れる', async () => {
  const env = await makeEnv();
  const first = await startServer({ repoDir: env.repoDir, dataDir: env.dataDir });
  let cookie;
  try {
    cookie = await login(first.port);
  } finally {
    await first.close();
  }
  const second = await startServer({ repoDir: env.repoDir, dataDir: env.dataDir });
  try {
    const res = await request(second.port, { path: '/', headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const out = await request(second.port, {
      method: 'POST',
      path: '/logout',
      headers: { Cookie: cookie, Origin: `http://127.0.0.1:${second.port}` },
    });
    assert.equal(out.status, 302);
  } finally {
    await second.close();
  }
  const third = await startServer({ repoDir: env.repoDir, dataDir: env.dataDir });
  try {
    const res = await request(third.port, { path: '/', headers: { Cookie: cookie } });
    assert.equal(res.status, 302, 'ログアウトしたあとは、作り直しても入れない');
  } finally {
    await third.close();
    await env.cleanup();
  }
});

test('画面：間違えると文言が出て、5 回目で待たされ、待っている間は正しくても入れない', async () => {
  const env = await makeEnv();
  let t = 0;
  const srv = await startServer({ repoDir: env.repoDir, dataDir: env.dataDir, now: () => t });
  try {
    const first = await postLogin(srv.port, 'admin', 'bad');
    assert.equal(first.status, 401);
    assert.match(first.text, /ユーザー名かパスワードが違います/);
    for (let i = 0; i < 3; i++) await postLogin(srv.port, 'admin', 'bad');
    const fifth = await postLogin(srv.port, 'admin', 'bad');
    assert.match(fifth.text, /30 秒お待ちください/);
    const locked = await postLogin(srv.port, 'admin', 'test-password-1');
    assert.equal(locked.status, 429);
    t += 31_000;
    const ok = await postLogin(srv.port, 'admin', 'test-password-1');
    assert.equal(ok.status, 302);
    const cookie = ok.headers['set-cookie'][0];
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
  } finally {
    await srv.close();
    await env.cleanup();
  }
});

test('画面：パスワード未設定のときは案内を出す', async () => {
  const env = await makeEnv({ withAuth: false });
  const srv = await startServer({ repoDir: env.repoDir, dataDir: env.dataDir });
  try {
    const res = await request(srv.port, { path: '/login' });
    assert.match(
      res.text,
      /パスワードがまだ決まっていません。ラズパイで npm run set-password を実行してください/,
    );
  } finally {
    await srv.close();
    await env.cleanup();
  }
});
