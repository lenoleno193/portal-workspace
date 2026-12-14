import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, startServer, request, login } from './helper.js';

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');

async function withNew(fn) {
  const env = await makeEnv();
  const git = (...a) => execFileSync('git', a, { cwd: env.repoDir, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@example.com');
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
  const log = path.join(env.root, 'fake.log');
  const srv = await startServer({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    claudeBin: fake,
    push: false,
    pmEnv: { ...process.env, FAKE_LOG: log, PORTAL_GIT_PUSH: '0' },
  });
  const cookie = await login(srv.port);
  const get = (p) => request(srv.port, { path: p, headers: { Cookie: cookie } });
  const post = (fields, { origin = `http://127.0.0.1:${srv.port}`, withCookie = true } = {}) => {
    const body = new URLSearchParams(fields).toString();
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(body),
    };
    if (withCookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    return request(srv.port, { method: 'POST', path: '/projects/new', headers, body });
  };
  const waitIdle = async (name) => {
    for (let i = 0; i < 100; i++) {
      const s = JSON.parse((await get(`/projects/${name}/pm/status`)).text);
      if (!s.running && s.messages.length >= 2) return s;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('PM が終わりませんでした');
  };
  try {
    await fn({ srv, env, git, get, post, waitIdle, log });
  } finally {
    await srv.close();
    await env.cleanup();
  }
}

const ok = { name: 'step-dojo', title: '歩数道場', idea: '歩いて強くなる' };

test('画面が出る。一覧にリンクがある', () =>
  withNew(async ({ get }) => {
    const page = await get('/projects/new');
    assert.equal(page.status, 200);
    assert.match(page.text, /フォルダ名/);
    assert.match(page.text, /ざっくりした思いつき/);
    assert.match((await get('/projects')).text, /href="\/projects\/new"/);
  }));

test('規則外・portal・重複は理由を出し、入力を残す', () =>
  withNew(async ({ post, env }) => {
    for (const name of ['A', 'a', '1abc', 'ab_c', '-ab', 'a'.repeat(41), '../x']) {
      const res = await post({ ...ok, name, idea: '残る思いつき' });
      assert.equal(res.status, 400, name);
      assert.match(res.text, /英小文字・数字・ハイフン/);
      assert.match(res.text, /残る思いつき/);
    }
    const portal = await post({ ...ok, name: 'portal' });
    assert.equal(portal.status, 400);
    assert.match(portal.text, /使えません/);
    const dup = await post({ ...ok, name: 'alpha' });
    assert.equal(dup.status, 400);
    assert.match(dup.text, /もうあります/);
    assert.match(dup.text, /歩数道場/);
    assert.equal((await post({ ...ok, title: '' })).status, 400);
    assert.equal((await post({ ...ok, title: 'あ'.repeat(41) })).status, 400);
    assert.equal((await post({ ...ok, idea: 'あ'.repeat(2001) })).status, 400);
    assert.deepEqual(await readdir(path.join(env.repoDir, 'projects')), ['.gitkeep', 'alpha']);
  }));

test('起こすと、ファイルが 2 つだけ作られ、そのフォルダだけが commit される', () =>
  withNew(async ({ post, env, git, waitIdle }) => {
    await writeFile(path.join(env.repoDir, 'outside.txt'), '外の変更');
    git('add', 'outside.txt'); // 別の変更が index に入っていても巻き込まない
    const res = await post(ok);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/projects/step-dojo/pm');
    await waitIdle('step-dojo');

    const dir = path.join(env.repoDir, 'projects', 'step-dojo');
    assert.deepEqual((await readdir(dir)).sort(), ['docs', 'project.json']);
    const json = JSON.parse(await readFile(path.join(dir, 'project.json'), 'utf8'));
    assert.equal(json.title, '歩数道場');
    assert.ok(!Number.isNaN(Date.parse(json.createdAt)));
    assert.ok((await readdir(path.join(dir, 'docs'), { all: true })).includes('.gitkeep'));

    const msgs = git('log', '--format=%s', '-n', '5').split('\n');
    assert.ok(msgs.includes('[step-dojo] プロジェクトを起こす'));
    const files = git('show', '--name-only', '--format=', 'HEAD~0')
      .split('\n')
      .filter(Boolean)
      .sort();
    const startCommit = git('log', '--format=%H %s')
      .split('\n')
      .find((l) => l.includes('プロジェクトを起こす'));
    const changed = git('show', '--name-only', '--format=', startCommit.split(' ')[0])
      .split('\n')
      .filter(Boolean)
      .sort();
    assert.deepEqual(changed, [
      'projects/step-dojo/docs/.gitkeep',
      'projects/step-dojo/project.json',
    ]);
    assert.ok(files.length > 0);
    assert.match(git('status', '--porcelain'), /^A {2}outside\.txt/m);
  }));

test('PM に最初の発言が送られ、一覧と画面で表示名が使われる', () =>
  withNew(async ({ post, get, waitIdle, log }) => {
    await post({ ...ok, idea: '歩いて強くなる\n毎日続ける' });
    const s = await waitIdle('step-dojo');
    assert.equal(s.messages[0].role, 'you');
    assert.match(s.messages[0].text, /新しいプロジェクト『歩数道場』を起こしました/);
    assert.match(s.messages[0].text, /歩いて強くなる\n毎日続ける/);
    assert.match(s.messages[0].text, /docs\/overview\.html/);
    assert.equal(s.messages[1].role, 'pm');
    const call = JSON.parse((await readFile(log, 'utf8')).trim().split('\n')[0]);
    assert.match(call[call.indexOf('--append-system-prompt') + 1], /\/projects\/new/);
    assert.match((await get('/projects')).text, /歩数道場/);
    assert.match((await get('/projects/step-dojo')).text, /<h1>歩数道場<\/h1>/);
    assert.match((await get('/projects/step-dojo/pm')).text, /歩数道場/);
  }));

test('project.json が壊れていてもフォルダ名で出る', () =>
  withNew(async ({ get, env }) => {
    await writeFile(path.join(env.repoDir, 'projects', 'alpha', 'project.json'), '{こわれた');
    const list = await get('/projects');
    assert.equal(list.status, 200);
    assert.match(list.text, />alpha</);
    assert.equal((await get('/projects/alpha')).status, 200);
  }));

test('ログインなし・Origin なしは断る', () =>
  withNew(async ({ post, srv, env }) => {
    const anon = await post(ok, { withCookie: false });
    assert.equal(anon.status, 302);
    assert.equal(anon.headers.location, '/login');
    assert.equal((await request(srv.port, { path: '/projects/new' })).status, 302);
    assert.equal((await post(ok, { origin: '' })).status, 403);
    assert.equal((await post(ok, { origin: 'http://evil.example' })).status, 403);
    assert.deepEqual(await readdir(path.join(env.repoDir, 'projects')), ['.gitkeep', 'alpha']);
  }));
