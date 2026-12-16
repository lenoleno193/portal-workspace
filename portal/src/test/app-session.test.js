// ポータル側：/api/session（アプリがログインを確かめに来る入口）と、アプリを開くリンク、アプリの作業の画面の道
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeAppEnv, startServer, request, login, freePort, waitFor, git } from './helper.js';
import { cookieNameFor } from '../app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeClaude = path.join(here, 'fake-claude.js');
const fakeNpm = path.join(here, 'fake-npm.js');
const fakeRelease = path.join(here, 'fake-release.js');

const REPLY = 'ボタンを直します。\n[依頼]\nvalue.txt を new にする。\n[/依頼]';

async function withServer(fn) {
  const env = await makeAppEnv();
  const trialPort = await freePort();
  const appReleasesDir = path.join(env.root, 'app-releases');
  const srv = await startServer({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    claudeBin: fakeClaude,
    push: false,
    pmEnv: {
      ...process.env,
      FAKE_REPLY: REPLY,
      FAKE_TASK_WRITE: 'projects/alpha/src/value.txt',
      FAKE_CONTENT: 'new',
    },
    taskOptions: {
      workDir: path.join(env.root, 'work'),
      npmBin: fakeNpm,
      trialPort,
      releasesDir: path.join(env.root, 'releases'),
      appReleasesDir,
      releaseCmd: [process.execPath, fakeRelease, '{repo}', '{releases}', '成功'],
    },
  });
  const cookie = await login(srv.port);
  const get = (p, headers = {}) =>
    request(srv.port, { path: p, headers: { Cookie: cookie, ...headers } });
  const post = (p, fields = {}) => {
    const body = new URLSearchParams(fields).toString();
    return request(srv.port, {
      method: 'POST',
      path: p,
      headers: {
        Cookie: cookie,
        Origin: `http://127.0.0.1:${srv.port}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
      },
      body,
    });
  };
  const status = async (project) => JSON.parse((await get(`/projects/${project}/pm/status`)).text);
  try {
    await fn({ env, srv, cookie, get, post, status, appReleasesDir });
  } finally {
    const s = await status('alpha').catch(() => null);
    if (s?.task?.active && s.task.canCancel) {
      await post(`/projects/alpha/task/${s.task.id}/cancel`).catch(() => {});
      await waitFor(async () => !(await status('alpha')).task?.active).catch(() => {});
    }
    await srv.close();
    await env.cleanup();
  }
}

test('/api/session：ログイン済みは 204、そうでなければ 401（リダイレクトしない・no-store）', () =>
  withServer(async ({ srv, cookie }) => {
    const ok = await request(srv.port, { path: '/api/session', headers: { Cookie: cookie } });
    assert.equal(ok.status, 204);
    assert.equal(ok.headers['cache-control'], 'no-store');
    assert.equal(ok.text, '');
    const none = await request(srv.port, { path: '/api/session' });
    assert.equal(none.status, 401);
    assert.ok(!none.headers.location);
    assert.equal(none.headers['cache-control'], 'no-store');
    const bad = await request(srv.port, {
      path: '/api/session',
      headers: { Cookie: `${cookieNameFor(process.env.PORT)}=nope` },
    });
    assert.equal(bad.status, 401);
    // ほかの印の名前では通らない
    const other = await request(srv.port, {
      path: '/api/session',
      headers: { Cookie: cookie.replace('portal_sid_', 'x_') },
    });
    assert.equal(other.status, 401);
  }));

test('アプリ（alpha）の依頼 → 試作 → 反映 → 反映した → 「アプリを開く」リンク', () =>
  withServer(async ({ env, get, post, status, appReleasesDir }) => {
    const pmPost = await post('/projects/alpha/pm', { text: '直して', from: '/projects/alpha' });
    assert.equal(pmPost.status, 302);
    await waitFor(async () => (await status('alpha')).messages.some((m) => m.kind === 'request'));
    // 動いている版が無いうちは、概要にリンクが出ない
    const none = await get('/projects/alpha', { Host: 'pi.local:8800' });
    assert.ok(!none.text.includes('アプリを開く'));

    const r = await post('/projects/alpha/pm/request', { index: '2', from: '/projects/alpha' });
    assert.equal(r.status, 302);
    const s = await waitFor(async () => {
      const x = await status('alpha');
      return x.task?.state === 'trial' ? x : null;
    });
    assert.equal(s.task.label, '試作で確認待ち');
    assert.match(s.taskHtml, /本番に反映/);
    assert.equal(
      git(env.repoDir, 'log', '-1', '--format=%s', `task/${s.task.id}`),
      '[alpha] value.txt を new にする。',
    );

    assert.equal((await post(`/projects/alpha/task/${s.task.id}/reflect`)).status, 302);
    const done = await waitFor(async () => {
      const x = await status('alpha');
      return x.task?.state === 'done' ? x : null;
    });
    assert.match(done.task.result, /本番に反映しました/);
    assert.equal(done.task.appUrl, `http://127.0.0.1:8810/`);

    // 反映の結果は要望の画面の記録に、「アプリを開く」つきで出る（見ているホスト名＋番号）
    const rec = await get('/projects/alpha/wishes', { Host: 'pi.local:8800' });
    assert.match(
      rec.text,
      /href="http:\/\/pi\.local:8810\/"[^>]*target="_blank"[^>]*>アプリを開く/,
    );

    // 動いている版（current）ができると、概要にリンクが出る。変な Host なら出さない
    mkdirSync(path.join(appReleasesDir, 'alpha'), { recursive: true });
    writeFileSync(path.join(appReleasesDir, 'alpha', 'current'), 'x');
    const ov = await get('/projects/alpha', { Host: 'pi.local:8800' });
    assert.match(
      ov.text,
      /href="http:\/\/pi\.local:8810\/"[^>]*target="_blank"[^>]*rel="noopener">アプリを開く/,
    );
    const weird = await get('/projects/alpha', { Host: 'a"b' });
    assert.ok(!weird.text.includes('アプリを開く'));
    // ほかのプロジェクト（アプリでない portal）には出ない
    const portal = await get('/projects/portal', { Host: 'pi.local:8800' });
    assert.ok(!portal.text.includes('アプリを開く'));
  }));
