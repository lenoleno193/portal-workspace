// 作る種類（project.json の app.kind）：読み取り・決める操作・作り始めの止め・PM への指示・画面
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeAppEnv, startServer, request, login, freePort, waitFor, git } from './helper.js';
import { kindOf, readKind, kindRefusal, getProject } from '../projects.js';
import { setProjectKind } from '../writeback.js';
import { buildArgs, PmRunner } from '../pm.js';
import { kindCardHtml } from '../views.js';
import { loadChat } from '../chats.js';
import { loadWishes } from '../wishes.js';
import { TaskManager } from '../tasks.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeClaude = path.join(here, 'fake-claude.js');
const fakeNpm = path.join(here, 'fake-npm.js');
const fakeRelease = path.join(here, 'fake-release.js');

const system = (kind, name = 'alpha') => {
  const a = buildArgs({ text: 'こんにちは', name, from: '/', sessionId: null, kind });
  return a[a.indexOf('--append-system-prompt') + 1];
};
const pjPath = (env, id = 'alpha') => path.join(env.repoDir, 'projects', id, 'project.json');
const readPj = (env, id = 'alpha') => JSON.parse(readFileSync(pjPath(env, id), 'utf8'));
const writePj = (env, json, id = 'alpha') => {
  writeFileSync(pjPath(env, id), JSON.stringify(json, null, 2) + '\n');
  git(env.repoDir, 'add', '-A');
  git(env.repoDir, 'commit', '-q', '-m', 'pj');
};

async function withEnv(fn, projects = { alpha: { title: 'アルファ', note: '残す' } }) {
  const env = await makeAppEnv({ projects });
  try {
    await fn(env);
  } finally {
    await env.cleanup();
  }
}

test('種類の読み取り：web / android だけ。無い・知らない値・壊れたものは未定。port なしも正しい', async () => {
  assert.equal(kindOf({ app: { kind: 'web' } }), 'web');
  assert.equal(kindOf({ app: { kind: 'android' } }), 'android');
  for (const bad of [
    {},
    null,
    { app: {} },
    { app: { kind: 'ios' } },
    { app: { kind: 1 } },
    { app: 'web' },
  ]) {
    assert.equal(kindOf(bad), null, JSON.stringify(bad));
  }
  assert.equal(kindOf({ app: { kind: 'constructor' } }), null);
  await withEnv(async (env) => {
    writePj(env, { title: 'a', app: { kind: 'web' } });
    assert.equal(await readKind(path.join(env.repoDir, 'projects', 'alpha')), 'web');
    const p = await getProject(env.repoDir, 'alpha');
    assert.equal(p.kind, 'web');
    assert.equal(p.app, null); // 番号つきの app は、番号が付くまで null（意味は変えない）
    writePj(env, { title: 'a', app: { kind: 'web', port: 8812 } });
    assert.deepEqual((await getProject(env.repoDir, 'alpha')).app, { kind: 'web', port: 8812 });
    assert.equal(await readKind(path.join(env.repoDir, 'nothing')), null);
    assert.equal((await getProject(env.repoDir, 'portal')).kind, undefined);
  });
  assert.match(kindRefusal(null), /先に、作る種類（Web アプリかスマホアプリ）を決めてください/);
  assert.match(kindRefusal('android'), /スマホアプリを作る機能は準備中です/);
  assert.equal(kindRefusal('web'), '');
});

test('決める：他の値を残して書き、project.json だけをコミットする。同じ値ならコミットしない', () =>
  withEnv(async (env) => {
    writeFileSync(path.join(env.repoDir, 'projects', 'alpha', 'docs', 'dirty.md'), 'x'); // 別の未コミット
    const before = git(env.repoDir, 'rev-parse', 'HEAD');
    const r = await setProjectKind({ repoDir: env.repoDir, id: 'alpha', kind: 'web', push: false });
    assert.deepEqual(r, { ok: true, changed: true, pushError: '' });
    assert.deepEqual(readPj(env), { title: 'アルファ', note: '残す', app: { kind: 'web' } });
    assert.equal(
      git(env.repoDir, 'show', '--name-only', '--format=', 'HEAD'),
      'projects/alpha/project.json',
    );
    assert.equal(
      git(env.repoDir, 'log', '-1', '--format=%s'),
      '[alpha] 作る種類を Web アプリにする',
    );
    assert.match(git(env.repoDir, 'status', '--porcelain'), /dirty\.md/); // ほかは触らない
    const head = git(env.repoDir, 'rev-parse', 'HEAD');
    assert.notEqual(head, before);
    const same = await setProjectKind({
      repoDir: env.repoDir,
      id: 'alpha',
      kind: 'web',
      push: false,
    });
    assert.deepEqual(same, { ok: true, changed: false });
    assert.equal(git(env.repoDir, 'rev-parse', 'HEAD'), head);
    // 変更：番号などの値は残る
    writePj(env, { ...readPj(env), app: { kind: 'web', port: 8812 } });
    await setProjectKind({ repoDir: env.repoDir, id: 'alpha', kind: 'android', push: false });
    assert.deepEqual(readPj(env).app, { kind: 'android', port: 8812 });
    assert.equal(
      git(env.repoDir, 'log', '-1', '--format=%s'),
      '[alpha] 作る種類をスマホアプリにする',
    );
  }));

test('決める：project.json が無くても作る。src があれば断る。コミットに失敗したら元に戻す', () =>
  withEnv(async (env) => {
    // src がある → 断る（何も変えない）
    mkdirSync(path.join(env.repoDir, 'projects', 'alpha', 'src'), { recursive: true });
    const pj = readFileSync(pjPath(env), 'utf8');
    const refused = await setProjectKind({
      repoDir: env.repoDir,
      id: 'alpha',
      kind: 'web',
      push: false,
    });
    assert.equal(refused.ok, false);
    assert.match(
      refused.error,
      /もう作り始めているので、ここでは変えられません。PM に相談してください/,
    );
    assert.equal(readFileSync(pjPath(env), 'utf8'), pj);
    // コミットに失敗（pre-commit が落ちる）→ 中身も index も元に戻る
    git(env.repoDir, 'config', 'core.hooksPath', '.git/hooks');
    const hook = path.join(env.repoDir, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho NG >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    await import('node:fs/promises').then((fs) =>
      fs.rm(path.join(env.repoDir, 'projects', 'alpha', 'src'), { recursive: true }),
    );
    const head = git(env.repoDir, 'rev-parse', 'HEAD');
    const failed = await setProjectKind({
      repoDir: env.repoDir,
      id: 'alpha',
      kind: 'web',
      push: false,
    });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /commit/);
    assert.equal(readFileSync(pjPath(env), 'utf8'), pj);
    assert.equal(git(env.repoDir, 'rev-parse', 'HEAD'), head);
    assert.equal(git(env.repoDir, 'diff', '--cached', '--name-only'), '');
    // project.json が無いプロジェクトに失敗したときは、作ったファイルを消す
    mkdirSync(path.join(env.repoDir, 'projects', 'nofile'), { recursive: true });
    const f2 = await setProjectKind({
      repoDir: env.repoDir,
      id: 'nofile',
      kind: 'web',
      push: false,
    });
    assert.equal(f2.ok, false);
    assert.ok(!existsSync(path.join(env.repoDir, 'projects', 'nofile', 'project.json')));
    // hook を外せば、project.json が無くても作れる
    await import('node:fs/promises').then((fs) => fs.rm(hook));
    const ok = await setProjectKind({
      repoDir: env.repoDir,
      id: 'nofile',
      kind: 'android',
      push: false,
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(readPj(env, 'nofile'), { app: { kind: 'android' } });
  }));

test('push だけ失敗したときは、書いたまま成功（pushError に文）', () =>
  withEnv(async (env) => {
    const r = await setProjectKind({ repoDir: env.repoDir, id: 'alpha', kind: 'web', push: true });
    assert.equal(r.ok, true);
    assert.equal(r.changed, true);
    assert.ok(r.pushError); // remote が無い
    assert.equal(readPj(env).app.kind, 'web');
  }));

test('PM の指示：未定・android・web の 3 種類。portal は今のまま', () => {
  const und = system(null);
  assert.match(und, /作る種類（Web アプリかスマホアプリ）がまだ決まっていません/);
  assert.match(und, /画面の「作る種類」のボタンで/);
  assert.match(und, /違いとおすすめを、そのプロジェクトの使い方に合わせて短く/);
  assert.match(und, /VPN につながらないと基本使えない/);
  assert.match(und, /画面を閉じている間の記録（歩数・位置など）/);
  assert.match(und, /アプリを直すたびに更新のタップが要る/);
  assert.match(und, /決まるまで \[依頼\] の塊は書かないでください/);
  assert.match(und, /勝手に決めたり、決まったことのように資料に書いたり/);
  assert.ok(!und.includes('（指示の本文）'));
  const and = system('android');
  assert.match(and, /スマホアプリを作る機能は準備中です/);
  assert.match(and, /設計の相談までにして、\[依頼\] の塊は書かないでください/);
  assert.ok(!and.includes('（指示の本文）'));
  const web = system('web');
  assert.match(web, /\[依頼\]\n（指示の本文）\n\[\/依頼\]/);
  assert.match(web, /projects\/alpha\/src の中だけ/);
  assert.equal(system('web'), system(undefined)); // 既定は今の文
  const portal = system(null, 'portal');
  assert.match(portal, /\[依頼\]\n（指示の本文）\n\[\/依頼\]/);
  assert.match(portal, /コードは portal\/src の中だけが対象です/);
  assert.ok(!portal.includes('作る種類'));
});

test('PM は種類を毎回読み直す：会話の途中で決まっても、次の発言から変わる', () =>
  withEnv(async (env) => {
    const log = path.join(env.root, 'calls.log');
    const runner = new PmRunner({
      repoDir: env.repoDir,
      dataDir: env.dataDir,
      claudeBin: fakeClaude,
      push: false,
      env: { ...process.env, FAKE_LOG: log },
    });
    const sys = () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .map((a) => a[a.indexOf('--append-system-prompt') + 1]);
    await runner.start('alpha', '作りたい');
    await runner.wait('alpha');
    await setProjectKind({ repoDir: env.repoDir, id: 'alpha', kind: 'web', push: false });
    await runner.start('alpha', 'つづき');
    await runner.wait('alpha');
    const [first, second] = sys();
    assert.match(first, /まだ決まっていません/);
    assert.ok(!second.includes('まだ決まっていません'));
    assert.match(second, /\[依頼\]\n（指示の本文）/);
    assert.equal((await loadChat(env.dataDir, 'alpha')).messages.length >= 4, true);
  }));

test('画面の札：未定・決まった・動かせない・portal・相談の画面。エスケープと embed', () => {
  const project = { id: 'a-b', title: 't' };
  const und = kindCardHtml(project, { value: null, lock: '' }, { back: 'project' });
  assert.match(und, /<h3>作る種類<\/h3>/);
  assert.match(und, /まだ決まっていません。PM に相談してから選べます/);
  assert.match(und, /Web アプリにする/);
  assert.match(und, /スマホアプリにする（作る機能は準備中）/);
  assert.match(und, /action="\/projects\/a-b\/kind"/);
  assert.match(und, /name="kind" value="web"/);
  assert.match(und, /name="kind" value="android"/);
  assert.ok(!und.includes('target="_self"'));
  const emb = kindCardHtml(
    project,
    { value: null, lock: '' },
    { back: 'pm', from: '/x"><b>', embed: true },
  );
  assert.match(emb, /action="\/projects\/a-b\/kind\?embed=1" target="_self"/);
  assert.match(emb, /name="back" value="pm"/);
  assert.ok(!emb.includes('<b>'));
  assert.match(
    emb,
    /value="\/x&#34;&gt;&lt;b&gt;"|value="\/x&quot;&gt;&lt;b&gt;"|value="\/x&#x22;/,
  );
  // 決まった：概要では変更の入口（details の中）、相談では出さない
  const web = kindCardHtml(project, { value: 'web', lock: '' }, { back: 'project' });
  assert.match(web, /<p>Web アプリ<\/p><details><summary[^>]*>変更する<\/summary>/);
  assert.match(web, /name="kind" value="android"/);
  assert.ok(!web.includes('name="kind" value="web"'));
  assert.match(
    kindCardHtml(project, { value: 'android', lock: '' }, { back: 'project' }),
    /スマホアプリ（作る機能は準備中）<\/p>/,
  );
  assert.equal(kindCardHtml(project, { value: 'web', lock: '' }, { back: 'pm' }), '');
  // 動かせない
  const src = kindCardHtml(project, { value: 'web', lock: 'src' }, { back: 'project' });
  assert.match(src, /もう作り始めているので/);
  assert.ok(!src.includes('<form'));
  assert.match(
    kindCardHtml(project, { value: 'web', lock: 'task' }, { back: 'project' }),
    /作業が進んでいる間は/,
  );
  assert.equal(kindCardHtml(project, null, { back: 'project' }), '');
});

test('TaskManager.create：アプリで種類が web でなければ作らない（portal は今のまま）', () =>
  withEnv(
    async (env) => {
      const tm = new TaskManager({
        repoDir: env.repoDir,
        dataDir: env.dataDir,
        workDir: path.join(env.root, 'work'),
        claudeBin: fakeClaude,
        npmBin: fakeNpm,
        push: false,
        env: { ...process.env },
        trialPort: await freePort(),
      });
      await assert.rejects(
        tm.create({ project: 'alpha', instruction: 'a' }),
        /作る種類（Web アプリかスマホアプリ）を決めてください/,
      );
      await assert.rejects(
        tm.create({ project: 'droid', instruction: 'a' }),
        /スマホアプリを作る機能は準備中/,
      );
      assert.equal(tm.activeTask(), null);
      assert.equal(git(env.repoDir, 'worktree', 'list').split('\n').length, 1);
      tm.close();
    },
    { alpha: { title: 'a' }, droid: { title: 'd', app: { kind: 'android' } } },
  ));

async function withServer(fn, projects) {
  const env = await makeAppEnv({ projects });
  const trialPort = await freePort();
  const srv = await startServer({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    claudeBin: fakeClaude,
    push: false,
    pmEnv: {
      ...process.env,
      FAKE_LOG: path.join(env.root, 'calls.log'),
      FAKE_REPLY: '直します。\n[依頼]\nvalue.txt を new にする。\n[/依頼]',
      FAKE_TASK_WRITE: 'projects/alpha/src/value.txt',
      FAKE_CONTENT: 'new',
    },
    taskOptions: {
      workDir: path.join(env.root, 'work'),
      npmBin: fakeNpm,
      trialPort,
      releasesDir: path.join(env.root, 'releases'),
      appReleasesDir: path.join(env.root, 'app-releases'),
      releaseCmd: [process.execPath, fakeRelease, '{repo}', '{releases}', '成功'],
    },
  });
  const cookie = await login(srv.port);
  const get = (p, headers = {}) =>
    request(srv.port, { path: p, headers: { Cookie: cookie, ...headers } });
  const post = (p, fields = {}, headers = {}) => {
    const body = new URLSearchParams(
      Array.isArray(fields) ? fields : Object.entries(fields),
    ).toString();
    return request(srv.port, {
      method: 'POST',
      path: p,
      headers: {
        Cookie: cookie,
        Origin: `http://127.0.0.1:${srv.port}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        ...headers,
      },
      body,
    });
  };
  const status = async (project = 'alpha') =>
    JSON.parse((await get(`/projects/${project}/pm/status`)).text);
  try {
    await fn({ env, srv, get, post, status });
  } finally {
    const s = await status().catch(() => null);
    if (s?.task?.active && s.task.canCancel) {
      await post(`/projects/alpha/task/${s.task.id}/cancel`).catch(() => {});
      await waitFor(async () => !(await status()).task?.active).catch(() => {});
    }
    await srv.close();
    await env.cleanup();
  }
}

const UNDECIDED = {
  alpha: { title: 'アルファ', note: '残す' },
  droid: { title: 'ドロイド', app: { kind: 'android' } },
};

test('画面：未定の概要と相談に札。決めると消える／変更の入口に変わる。portal には出ない', () =>
  withServer(async ({ get, post, status }) => {
    const ov = await get('/projects/alpha');
    assert.equal(ov.status, 200);
    assert.equal((ov.text.match(/<h3>作る種類<\/h3>/g) ?? []).length, 2); // スマホの箱と PC の箱
    assert.match(ov.text, /まだ決まっていません。PM に相談してから選べます/);
    const pmPage = await get('/projects/alpha/pm?embed=1');
    assert.match(pmPage.text, /<div id="kindbox"><div class="card kind">/);
    assert.match(pmPage.text, /action="\/projects\/alpha\/kind\?embed=1" target="_self"/);
    assert.match((await status()).kindHtml, /Web アプリにする/);
    assert.ok(!(await get('/projects/portal')).text.includes('作る種類'));
    assert.equal((await status('portal')).kindHtml, '');

    const r = await post('/projects/alpha/kind', { kind: 'web', back: 'project' });
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, '/projects/alpha');
    const ov2 = await get('/projects/alpha');
    assert.match(ov2.text, /<p>Web アプリ<\/p><details>/);
    assert.ok(!ov2.text.includes('まだ決まっていません'));
    assert.equal((await status()).kindHtml, ''); // 相談の画面の札は消える
    assert.ok(!(await get('/projects/alpha/pm')).text.includes('<div class="card kind">'));
  }, UNDECIDED));

test('決める操作：戻り先は決まった形だけ。不正な値・portal・Origin 違い・作業中・src ありは断る', () =>
  withServer(async ({ env, get, post, srv }) => {
    const pm = await post('/projects/alpha/kind?embed=1', {
      kind: 'android',
      back: 'pm',
      from: '/projects/alpha',
    });
    assert.equal(pm.status, 302);
    assert.equal(pm.headers.location, '/projects/alpha/pm?from=%2Fprojects%2Falpha&embed=1');
    assert.equal(readPj(env).app.kind, 'android');
    // 戻り先に外の住所は入れられない
    const evil = await post('/projects/alpha/kind', {
      kind: 'web',
      back: 'pm',
      from: '//evil.example/x',
    });
    assert.equal(evil.status, 302);
    assert.ok(!evil.headers.location.includes('evil'));
    const evil2 = await post('/projects/alpha/kind', {
      kind: 'android',
      back: 'http://evil.example',
    });
    assert.equal(evil2.headers.location, '/projects/alpha');
    // 断る
    const bad = await post('/projects/alpha/kind', { kind: 'ios', back: 'project' });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /作る種類が正しくありません/);
    assert.match(bad.text, /<h3>作る種類<\/h3>/); // 概要の画面に理由を出す
    assert.equal((await post('/projects/alpha/kind', {})).status, 400);
    const portal = await post('/projects/portal/kind', { kind: 'web' });
    assert.equal(portal.status, 400);
    assert.equal((await post('/projects/nothing/kind', { kind: 'web' })).status, 404);
    assert.equal((await get('/projects/alpha/kind')).status, 404);
    const origin = await post(
      '/projects/alpha/kind',
      { kind: 'web' },
      { Origin: 'http://evil.example' },
    );
    assert.equal(origin.status, 403);
    const anon = await request(srv.port, {
      method: 'POST',
      path: '/projects/alpha/kind',
      headers: { Origin: `http://127.0.0.1:${srv.port}` },
    });
    assert.equal(anon.status, 302);
    assert.equal(readPj(env).app.kind, 'android'); // 断った分は変わっていない
    // src ができたら変えられない（相談の画面にも理由）
    mkdirSync(path.join(env.repoDir, 'projects', 'alpha', 'src'), { recursive: true });
    const locked = await post('/projects/alpha/kind', { kind: 'web', back: 'pm', from: '' });
    assert.equal(locked.status, 409);
    assert.match(
      locked.text,
      /もう作り始めているので、ここでは変えられません。PM に相談してください/,
    );
    assert.equal(readPj(env).app.kind, 'android');
  }, UNDECIDED));

test('決まったお知らせ：会話に残り、変わらなければ残らず、次の PM 呼び出し 1 回だけ文に付く', () =>
  withServer(async ({ env, post, status }) => {
    const log = path.join(env.root, 'calls.log');
    const notes = async () =>
      (await loadChat(env.dataDir, 'alpha')).messages.filter((m) => m.kind === 'note');
    const prompts = () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)[1]);
    await post('/projects/alpha/kind', { kind: 'web', back: 'project' });
    assert.equal((await notes()).length, 1);
    assert.equal(
      (await notes())[0].text,
      '作る種類が Web アプリに決まりました。依頼の札を出せます',
    );
    assert.equal((await loadChat(env.dataDir, 'alpha')).pendingKind, 'web');
    await post('/projects/alpha/kind', { kind: 'web', back: 'project' }); // 同じ値
    assert.equal((await notes()).length, 1);

    await post('/projects/alpha/pm', { text: 'つづき' });
    await waitFor(async () => !(await status()).running);
    await post('/projects/alpha/pm', { text: 'もう一度' });
    await waitFor(async () => !(await status()).running);
    const [first, second] = prompts();
    assert.match(
      first,
      /^（ポータルからのお知らせ：作る種類が Web アプリに決まりました。.*依頼の塊を書いてください）\n\nつづき$/s,
    );
    assert.equal(second, 'もう一度');
    assert.equal((await loadChat(env.dataDir, 'alpha')).pendingKind, null);

    await post('/projects/alpha/kind', { kind: 'android', back: 'project' }); // 変わった
    assert.match((await notes()).at(-1).text, /スマホアプリに決まりました（作る機能は準備中です）/);
  }, UNDECIDED));

test('未定・android：「直す担当に頼む」も「まとめて作る」も始まらず、札も要望も残る', () =>
  withServer(async ({ env, post, status }) => {
    await post('/projects/alpha/pm', { text: '作りたい' });
    await waitFor(async () => (await status()).messages.some((m) => m.kind === 'request'));
    await post('/projects/alpha/wishes/add', { text: '文字を大きく' });
    const wish = (await loadWishes(env.dataDir, 'alpha'))[0];
    const check = async (message) => {
      const idx = (await status()).messages.findIndex((m) => m.kind === 'request');
      const r = await post('/projects/alpha/pm/request', { index: String(idx), from: '' });
      assert.equal(r.status, 409);
      assert.match(r.text, message);
      assert.ok(!(await loadChat(env.dataDir, 'alpha')).messages[idx].taskId);
      const m = await post('/projects/alpha/wishes/make', [['id', wish.id]]);
      assert.equal(m.status, 409);
      assert.match(m.text, message);
      const w = (await loadWishes(env.dataDir, 'alpha'))[0];
      assert.equal(w.state, 'saved');
      assert.equal(w.taskId, null);
      assert.equal(git(env.repoDir, 'worktree', 'list').split('\n').length, 1);
      assert.equal((await status()).task, null);
    };
    await check(/先に、作る種類（Web アプリかスマホアプリ）を決めてください/);
    await post('/projects/alpha/kind', { kind: 'android', back: 'project' });
    await check(/スマホアプリを作る機能は準備中です/);
    // 選ばずに作るのは、これまでどおり「選んでください」
    assert.match((await post('/projects/alpha/wishes/make', {})).text, /選んでください/);
    // Web に決めると通る（port が無い状態から、初回の作業で port が付く）
    await post('/projects/alpha/kind', { kind: 'web', back: 'project' });
    const idx = (await status()).messages.findIndex((m) => m.kind === 'request');
    assert.equal(
      (await post('/projects/alpha/pm/request', { index: String(idx), from: '' })).status,
      302,
    );
    const s = await waitFor(async () => {
      const x = await status();
      return x.task?.state === 'trial' ? x : null;
    });
    const json = JSON.parse(
      git(env.repoDir, 'show', `task/${s.task.id}:projects/alpha/project.json`),
    );
    assert.deepEqual(json.app, { kind: 'web', port: 8810 });
    assert.equal(json.note, '残す');
    // 作業が進んでいる間は、種類を変えられない
    const busy = await post('/projects/alpha/kind', { kind: 'android', back: 'project' });
    assert.equal(busy.status, 409);
    assert.match(busy.text, /作業が進んでいる間は/);
  }, UNDECIDED));
