import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { makeEnv, startServer, request, postLogin } from './helper.js';
import {
  saveAuth,
  loadAuth,
  verifyLogin,
  LoginLimiter,
  SessionStore,
  authFilePath,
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
