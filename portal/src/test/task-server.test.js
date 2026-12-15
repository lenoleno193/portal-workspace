import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeGitEnv, startServer, request, login, git, freePort, waitFor } from './helper.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeClaude = path.join(here, 'fake-claude.js');
const fakeNpm = path.join(here, 'fake-npm.js');
const fakeRelease = path.join(here, 'fake-release.js');

const REPLY =
  'ボタンの文言を直せば解決します。\n[依頼]\nvalue.txt を new にする。npm test を通す。\n[/依頼]';

async function withServer(fn, { reply = REPLY } = {}) {
  const env = await makeGitEnv();
  const trialPort = await freePort();
  const srv = await startServer({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    claudeBin: fakeClaude,
    push: false,
    pmEnv: {
      ...process.env,
      FAKE_REPLY: reply,
      FAKE_TASK_WRITE: 'portal/src/value.txt',
      FAKE_CONTENT: 'new',
    },
    taskOptions: {
      workDir: path.join(env.root, 'work'),
      npmBin: fakeNpm,
      trialPort,
      releasesDir: path.join(env.root, 'releases'),
      releaseCmd: [process.execPath, fakeRelease, '{repo}', '{releases}', '成功'],
    },
  });
  const cookie = await login(srv.port);
  const get = (p) => request(srv.port, { path: p, headers: { Cookie: cookie } });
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
  const status = async (project = 'portal') =>
    JSON.parse((await get(`/projects/${project}/pm/status`)).text);
  try {
    await fn({ env, get, post, status, trialPort, srv });
  } finally {
    const s = await status().catch(() => null);
    if (s?.task?.active && s.task.canCancel)
      await post(`/projects/portal/task/${s.task.id}/cancel`);
    await waitFor(
      async () => !(await status().catch(() => ({ task: { active: true } }))).task?.active,
    );
    await srv.close();
    await env.cleanup();
  }
}

const ask = async ({ post, status }, project = 'portal') => {
  const r = await post(`/projects/${project}/pm`, { text: '文言を直したい' });
  assert.equal(r.status, 302);
  return waitFor(async () => {
    const s = await status(project);
    return !s.running && s.messages.length >= 2 ? s : null;
  });
};

test('PM の返事の依頼の塊は、会話では指示とボタンになる', () =>
  withServer(async (ctx) => {
    const s = await ask(ctx);
    const texts = s.messages.map((m) => m.text).join('\n');
    assert.ok(!texts.includes('[依頼]'), '塊が会話に出ています');
    assert.equal(s.messages[1].text, 'ボタンの文言を直せば解決します。');
    const req = s.messages[2];
    assert.equal(req.kind, 'request');
    assert.equal(req.text, 'value.txt を new にする。npm test を通す。');
    assert.match(s.chatHtml, /直す担当に頼む/);
    assert.match(s.chatHtml, /action="\/projects\/portal\/pm\/request"/);
    assert.match(s.chatHtml, /name="index" value="2"/);
    const page = await ctx.get('/projects/portal/pm');
    assert.match(page.text, /直す担当への依頼/);
    assert.match(page.text, /id="taskbox"/);
  }));

test('ほかのプロジェクトの依頼は「次の段で」と出し、ボタンにしない', () =>
  withServer(async (ctx) => {
    const s = await ask(ctx, 'alpha');
    assert.ok(!s.messages.some((m) => m.kind === 'request'));
    assert.match(s.messages.map((m) => m.text).join('\n'), /直す担当は次の段で作ります/);
    const r = await ctx.post('/projects/alpha/pm/request', { index: '2' });
    assert.equal(r.status, 400);
    assert.match(r.text, /次の段で作ります/);
  }));

test('頼む → 試作で確認待ち → 本番に反映 → 反映した（画面と状態の道で）', () =>
  withServer(async (ctx) => {
    const { get, post, status, env, trialPort } = ctx;
    await ask(ctx);
    // ログインしていない POST は通らない
    const anon = await request(ctx.srv.port, {
      method: 'POST',
      path: '/projects/portal/pm/request',
      headers: { Origin: `http://127.0.0.1:${ctx.srv.port}` },
    });
    assert.equal(anon.status, 302);

    const r = await post('/projects/portal/pm/request', { index: '2', from: '/projects/portal' });
    assert.equal(r.status, 302);
    const s = await waitFor(async () => {
      const x = await status();
      return x.task?.state === 'trial' ? x : null;
    });
    assert.equal(s.task.label, '試作で確認待ち');
    assert.match(s.task.trialUrl, new RegExp(`^http://127\\.0\\.0\\.1:${trialPort}/$`));
    assert.match(s.taskHtml, /本番に反映/);
    assert.match(s.taskHtml, /target="_blank"/);
    assert.match(s.taskHtml, /やめる/);
    // 依頼の項目は「頼みました」になり、2 回は頼めない
    assert.match(s.chatHtml, /頼みました（作業/);
    const again = await post('/projects/portal/pm/request', { index: '2' });
    assert.equal(again.status, 400);
    // プロジェクト一覧にも小さく出る
    assert.match((await get('/projects')).text, /試作で確認待ち/);

    const done = await post(`/projects/portal/task/${s.task.id}/reflect`, {
      from: '/projects/portal',
    });
    assert.equal(done.status, 302);
    const fin = await waitFor(async () => {
      const x = await status();
      return x.task?.state === 'done' ? x : null;
    });
    assert.match(fin.task.result, /本番に反映しました/);
    assert.equal(readFileSync(path.join(env.repoDir, 'portal', 'src', 'value.txt'), 'utf8'), 'new');
    assert.ok(!existsSync(path.join(env.root, 'work', s.task.id)));
    assert.equal(git(env.repoDir, 'branch', '--list', 'task/*'), '');
    // 反映が済んだら、新しい作業を頼める
    assert.equal(fin.task.canCancel, false);
  }));

test('やめるボタン：試作を止めて片付く。終わった作業・知らない作業は断る', () =>
  withServer(async (ctx) => {
    const { post, status } = ctx;
    await ask(ctx);
    await post('/projects/portal/pm/request', { index: '2' });
    const s = await waitFor(async () => {
      const x = await status();
      return x.task?.state === 'trial' ? x : null;
    });
    const chat = JSON.parse(
      readFileSync(path.join(ctx.env.dataDir, 'chats', 'portal.json'), 'utf8'),
    );
    assert.equal(chat.messages[2].taskId, s.task.id);
    const stop = await post(`/projects/portal/task/${s.task.id}/cancel`, {});
    assert.equal(stop.status, 302);
    const x = await status();
    assert.equal(x.task.state, 'cancelled');
    assert.ok(!existsSync(path.join(ctx.env.root, 'work', s.task.id)));
    // 終わった作業の「やめる」は断る
    const bad = await post(`/projects/portal/task/${s.task.id}/cancel`, {});
    assert.equal(bad.status, 409);
    const missing = await post('/projects/portal/task/nothing/cancel', {});
    assert.equal(missing.status, 404);
  }));

test('埋め込み（右の PM）から頼む・反映する：戻り先は埋め込みのまま。左の列の札も出る', () =>
  withServer(async (ctx) => {
    const { get, post, status } = ctx;
    await ask(ctx);
    const wishes = '/projects/portal/wishes';
    const back = `/projects/portal/pm?from=${encodeURIComponent(wishes)}&embed=1`;
    const r = await post('/projects/portal/pm/request?embed=1', { index: '2', from: wishes });
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, back);
    const s = await waitFor(async () => {
      const x = await status();
      return x.task?.state === 'trial' ? x : null;
    });
    // 埋め込みの状態には、埋め込みの形のボタン（反映・やめる）が入る
    const emb = JSON.parse(
      (await get(`/projects/portal/pm/status?embed=1&from=${encodeURIComponent(wishes)}`)).text,
    );
    assert.match(
      emb.taskHtml,
      /action="\/projects\/portal\/task\/[^/]+\/reflect\?embed=1" target="_self"/,
    );
    assert.match(emb.taskHtml, /target="_blank" rel="noopener">試作を開く/);
    // 左の列と、プロジェクト名の横に、確認待ちの札
    const home = await get('/');
    assert.match(
      home.text,
      /<a class="pj" href="\/projects\/portal" title="ポータル"><span class="pn">ポータル<\/span><span class="pill p-y">試作で確認待ち/,
    );
    const proj = await get('/projects/portal/docs');
    assert.match(proj.text, /<h1>ポータル<\/h1><span class="pill p-y">試作で確認待ち<\/span>/);
    // 要望の画面にいる間でも、右の区画から押したときは、右の区画のまま（要望の画面へ飛ばない）
    const done = await post(`/projects/portal/task/${s.task.id}/reflect?embed=1`, { from: wishes });
    assert.equal(done.status, 302);
    assert.equal(done.headers.location, back);
    await waitFor(async () => ((await status()).task?.state === 'done' ? true : null));
  }));
