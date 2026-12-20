// アプリ（projects/<id>/src）を直す流れの試験。偽の claude・npm・release と、一時の git リポジトリを使う
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rm } from 'node:fs/promises';
import { TaskManager, hostNameOf } from '../tasks.js';
import { fixTarget, stripSecrets, releasesDirFor, agentSystem, agentRules } from '../target.js';
import { buildArgs } from '../pm.js';
import { allocateAppPort } from '../projects.js';
import { makeAppEnv, makeEnv, git, freePort, waitFor } from './helper.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeClaude = path.join(here, 'fake-claude.js');
const fakeNpm = path.join(here, 'fake-npm.js');
const fakeRelease = path.join(here, 'fake-release.js');

const lines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

async function withApp(opts, fn) {
  const o = typeof opts === 'function' ? {} : opts;
  const run = typeof opts === 'function' ? opts : fn;
  const env = await makeAppEnv({ projects: o.projects });
  const trialPort = await freePort();
  const portalPort = await freePort();
  const p = (name) => path.join(env.root, name);
  const childEnv = {
    ...process.env,
    CLAUDE_CODE_OAUTH_TOKEN: 'secret-token',
    ANTHROPIC_API_KEY: 'secret-key',
    FAKE_LOG: p('claude.log'),
    FAKE_ENV_LOG: p('claude-env.log'),
    FAKE_NPM_LOG: p('npm.log'),
    FAKE_RELEASE_LOG: p('release.log'),
    FAKE_TASK_MODE: 'ok',
    FAKE_TASK_WRITE: o.write ?? 'projects/alpha/src/value.txt',
    FAKE_CONTENT: 'new-value',
  };
  const tm = new TaskManager({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    workDir: p('work'),
    claudeBin: fakeClaude,
    npmBin: fakeNpm,
    push: false,
    env: childEnv,
    trialPort,
    portalPort,
    portalCookie: `portal_sid_${portalPort}`,
    releasesDir: p('releases'),
    appReleasesDir: p('app-releases'),
    releaseCmd: [process.execPath, fakeRelease, '{repo}', '{releases}', '成功'],
  });
  const ctx = {
    tm,
    env,
    trialPort,
    portalPort,
    p,
    claude: () => lines(p('claude.log')),
    npm: () => lines(p('npm.log')),
    start: async (project = 'alpha', instruction = '画面を直してください\n2 行目') => {
      const r = await tm.create({ project, instruction });
      assert.equal(r.busy, false);
      await tm.wait(r.task.id);
      return r.task;
    },
    trialJson: async () => (await fetch(`http://127.0.0.1:${trialPort}/env`)).json(),
  };
  try {
    await run(ctx);
  } finally {
    tm.close();
    for (const t of tm.tasks.values()) await tm.cancel(t.id).catch(() => {});
    await env.cleanup();
  }
}

test('対象の切り替え：ポータルは今の値、ほかは projects/<id>/src。変な名前は例外', () => {
  const portal = fixTarget('portal');
  assert.equal(portal.srcRel, 'portal/src');
  assert.equal(portal.tag, '[portal]');
  assert.equal(portal.isApp, false);
  const app = fixTarget('health-manage');
  assert.equal(app.srcRel, 'projects/health-manage/src');
  assert.equal(app.tag, '[health-manage]');
  assert.equal(app.projectJsonRel, 'projects/health-manage/project.json');
  for (const bad of ['', 'a b', '../x', 'a/b', 'x;y', null, undefined]) {
    assert.throws(() => fixTarget(bad), /名前が正しくありません/);
  }
  const dirs = { releasesDir: '/r', appReleasesDir: '/a' };
  assert.equal(releasesDirFor(portal, dirs), '/r');
  assert.equal(releasesDirFor(app, dirs), path.join('/a', 'health-manage'));
});

test('秘密：CLAUDE_CODE_OAUTH_TOKEN と ANTHROPIC_ で始まるものだけを除く', () => {
  const out = stripSecrets({
    A: '1',
    CLAUDE_CODE_OAUTH_TOKEN: 'x',
    ANTHROPIC_API_KEY: 'y',
    PATH: 'p',
  });
  assert.deepEqual(out, { A: '1', PATH: 'p' });
});

test('Host から番号を除く：形が正しくなければ空', () => {
  assert.equal(hostNameOf('pi.local:8800'), 'pi.local');
  assert.equal(hostNameOf('192.168.0.5'), '192.168.0.5');
  assert.equal(hostNameOf('[::1]:8800'), '[::1]');
  assert.equal(hostNameOf('a b'), '');
  assert.equal(hostNameOf('x"><script>'), '');
  assert.equal(hostNameOf(undefined), '');
});

test('番号の割り当て：空いている最小（8810 から）、すでにあれば使う、重複・範囲外は断る', async () => {
  const env = await makeEnv({ withAuth: false });
  try {
    const put = (name, json) => {
      mkdirSync(path.join(env.repoDir, 'projects', name), { recursive: true });
      writeFileSync(path.join(env.repoDir, 'projects', name, 'project.json'), JSON.stringify(json));
    };
    put('a', { title: 'a' });
    assert.deepEqual(await allocateAppPort(env.repoDir, 'a'), { port: 8810, fresh: true });
    put('b', { app: { kind: 'web', port: 8810 } });
    put('c', { app: { kind: 'web', port: 8812 } });
    assert.deepEqual(await allocateAppPort(env.repoDir, 'a'), { port: 8811, fresh: true });
    assert.deepEqual(await allocateAppPort(env.repoDir, 'c'), { port: 8812, fresh: false });
    put('d', { app: { kind: 'web', port: 8810 } }); // b と重なる
    await assert.rejects(allocateAppPort(env.repoDir, 'd'), /ほかのプロジェクト（b）/);
    for (const port of [8800, 8801, 8809, 8900, 88.5, '8815']) {
      put('e', { app: { kind: 'web', port } });
      await assert.rejects(allocateAppPort(env.repoDir, 'e'), /正しくありません/, String(port));
    }
    for (let i = 0; i < 90; i++) put(`full${i}`, { app: { kind: 'web', port: 8810 + i } });
    put('z', {});
    await assert.rejects(allocateAppPort(env.repoDir, 'z'), /空きがありません|重なって/);
  } finally {
    await env.cleanup();
  }
});

test('アプリの流れ：ひな形 → 直す → 試作 → 反映 → 反映した（src と project.json だけがコミットされる）', () =>
  withApp(async (c) => {
    const { tm, env, p, trialPort, portalPort } = c;
    const mainBefore = git(env.repoDir, 'rev-parse', 'HEAD');
    const task = await c.start();
    assert.equal(task.state, 'trial', task.result);
    assert.equal(task.appPort, 8810);

    // 直す担当への呼び出し：許可は projects/alpha/src だけ。決まりに APP_DATA_DIR などが入る
    const [args] = c.claude();
    assert.ok(args.includes('sonnet'));
    const edit = args.find((a) => a.startsWith('Edit('));
    assert.match(edit, /^Edit\(\/\/.*\/projects\/alpha\/src\/\*\*\)$/);
    assert.ok(!args.some((a) => a.includes('portal/src')));
    assert.match(args[1], /画面を直してください/);
    assert.match(args[1], /projects\/alpha\/src の中だけ/);
    assert.match(args[1], /APP_DATA_DIR/);
    assert.match(args[args.indexOf('--append-system-prompt') + 1], /Node の標準機能だけ/);

    // 枝のコミット：src（ひな形＋直し）と project.json だけ。件名は [alpha]
    const branch = `task/${task.id}`;
    assert.equal(
      git(env.repoDir, 'log', '-1', '--format=%s', branch),
      '[alpha] 画面を直してください',
    );
    const files = git(env.repoDir, 'show', '--name-only', '--format=', branch).split('\n');
    assert.ok(files.includes('projects/alpha/project.json'));
    assert.ok(files.includes('projects/alpha/src/server.js'));
    assert.ok(files.includes('projects/alpha/src/value.txt'));
    assert.ok(
      files.every(
        (f) => f === 'projects/alpha/project.json' || f.startsWith('projects/alpha/src/'),
      ),
    );
    assert.ok(!files.some((f) => f.includes('node_modules')));
    const json = JSON.parse(git(env.repoDir, 'show', `${branch}:projects/alpha/project.json`));
    assert.deepEqual(json.app, { kind: 'web', port: 8810 });
    assert.equal(json.title, 'アルファ');
    assert.equal(
      JSON.parse(git(env.repoDir, 'show', `${branch}:projects/alpha/src/app-info.json`)).title,
      'アルファ',
    );
    assert.equal(git(env.repoDir, 'show', `${branch}:projects/alpha/src/value.txt`), 'new-value');
    // main にはまだ何も入っていない
    assert.equal(git(env.repoDir, 'rev-parse', 'HEAD'), mainBefore);
    assert.ok(!existsSync(path.join(env.repoDir, 'projects', 'alpha', 'src')));

    // npm は projects/alpha/src で動き、合言葉は渡っていない。claude には渡っている
    assert.ok(c.npm().length >= 3);
    for (const n of c.npm()) {
      assert.ok(n.cwd.endsWith(path.join('projects', 'alpha', 'src')), n.cwd);
      assert.equal(n.secret, false);
    }
    assert.deepEqual(lines(p('claude-env.log')), [{ hasToken: true }]);

    // 試作：src で起動、空の置き場、ポータルの実際の番号、合言葉なし、auth.json なし
    const e = await c.trialJson();
    assert.equal(e.PORT, String(trialPort));
    assert.equal(e.APP_DATA_DIR, path.join(p('work'), `${task.id}-data`));
    assert.equal(e.PORTAL_URL, `http://127.0.0.1:${portalPort}`);
    assert.equal(e.PORTAL_PORT, String(portalPort));
    assert.equal(e.PORTAL_COOKIE, `portal_sid_${portalPort}`);
    assert.equal(e.token, false);
    assert.deepEqual(e.anthropic, []);
    assert.ok(e.cwd.endsWith(path.join('projects', 'alpha', 'src')));
    assert.deepEqual(readdirSync(e.APP_DATA_DIR), []);
    assert.equal(tm.view(task, 'pi.local:8800').trialUrl, `http://pi.local:${trialPort}/`);
    assert.equal(tm.view(task, 'pi.local:8800').appUrl, null);

    // 反映：--app alpha が渡り、置き場は app-releases/alpha
    const r = await tm.reflect(task.id);
    assert.equal(r.ok, true);
    for (let i = 0; i < 100 && tm.get(task.id).state === 'releasing'; i++) {
      await new Promise((res) => setTimeout(res, 100));
      await tm.refresh();
    }
    assert.equal(tm.get(task.id).state, 'done', tm.get(task.id).result);
    const [rel] = lines(p('release.log'));
    assert.equal(rel.releases, path.join(p('app-releases'), 'alpha'));
    assert.deepEqual(rel.extra, ['--app', 'alpha']);
    assert.ok(existsSync(path.join(p('app-releases'), 'alpha', 'history.log')));
    assert.ok(!existsSync(path.join(p('releases'), 'history.log')));
    assert.equal(tm.view(tm.get(task.id), 'pi.local:8800').appUrl, 'http://pi.local:8810/');
    assert.ok(existsSync(path.join(env.repoDir, 'projects', 'alpha', 'src', 'server.js')));
    // 片付いている
    await waitFor(() => !existsSync(path.join(p('work'), task.id)));
    await waitFor(() => !existsSync(path.join(p('work'), `${task.id}-data`)));
  }));

test('やめたとき・失敗したとき、main には何も残らない（src も project.json も）', () =>
  withApp({ write: '' }, async (c) => {
    const { env } = c;
    const before = git(env.repoDir, 'rev-parse', 'HEAD');
    const pj = readFileSync(path.join(env.repoDir, 'projects', 'alpha', 'project.json'), 'utf8');
    const task = await c.start(); // 直す担当が何も書かない → 失敗
    assert.equal(task.state, 'failed');
    assert.match(task.result, /変更がありませんでした（ひな形のままです）/);
    assert.equal(git(env.repoDir, 'rev-parse', 'HEAD'), before);
    assert.equal(git(env.repoDir, 'status', '--porcelain'), '');
    assert.equal(git(env.repoDir, 'branch', '--list', 'task/*'), '');
    assert.equal(git(env.repoDir, 'worktree', 'list').split('\n').length, 1);
    assert.equal(
      readFileSync(path.join(env.repoDir, 'projects', 'alpha', 'project.json'), 'utf8'),
      pj,
    );
    assert.ok(!existsSync(path.join(env.repoDir, 'projects', 'alpha', 'src')));
  }));

test('直す担当が src の外・project.json・portal/src・別プロジェクトを書き換えても、取り入れない', () =>
  withApp(
    {
      write:
        'projects/alpha/src/value.txt,projects/alpha/project.json,portal/src/value.txt,projects/beta/x.txt,outside.txt',
      projects: { alpha: { title: 'アルファ', app: { kind: 'web' } }, beta: { title: 'ベータ' } },
    },
    async (c) => {
      const { env } = c;
      const task = await c.start();
      assert.equal(task.state, 'trial', task.result);
      const branch = `task/${task.id}`;
      const files = git(env.repoDir, 'show', '--name-only', '--format=', branch).split('\n');
      assert.ok(
        files.every(
          (f) => f === 'projects/alpha/project.json' || f.startsWith('projects/alpha/src/'),
        ),
        files.join(),
      );
      const json = JSON.parse(git(env.repoDir, 'show', `${branch}:projects/alpha/project.json`));
      assert.deepEqual(json, { title: 'アルファ', app: { kind: 'web', port: 8810 } }); // 直す担当の書き換えは戻された
      assert.equal(git(env.repoDir, 'show', `${branch}:portal/src/value.txt`), 'good');
      assert.ok(task.log.some((l) => l.includes('project.json の変更は取り入れません')));
      assert.ok(task.log.some((l) => l.includes('の外の変更は取り入れません')));
    },
  ));

test('すでに src と app.port があるプロジェクト：ひな形も project.json の変更もしない。番号は別のアプリと重ならない', () =>
  withApp(
    {
      projects: {
        alpha: { title: 'アルファ', app: { kind: 'web', port: 8813 } },
        beta: { title: 'b' },
      },
    },
    async (c) => {
      const { env } = c;
      const src = path.join(env.repoDir, 'projects', 'alpha', 'src');
      mkdirSync(src, { recursive: true });
      writeFileSync(
        path.join(src, 'server.js'),
        readFileSync(path.join(env.repoDir, 'portal', 'src', 'server.js')),
      );
      writeFileSync(path.join(src, 'value.txt'), 'good');
      writeFileSync(path.join(src, 'package.json'), '{"scripts":{"test":"true","lint":"true"}}');
      git(env.repoDir, 'add', '-A');
      git(env.repoDir, 'commit', '-q', '-m', 'alpha src');
      const task = await c.start();
      assert.equal(task.state, 'trial', task.result);
      assert.equal(task.appPort, 8813);
      const files = git(env.repoDir, 'show', '--name-only', '--format=', `task/${task.id}`);
      assert.equal(files, 'projects/alpha/src/value.txt');
      assert.ok(!task.log.some((l) => l.includes('ひな形を写しました')));
      await c.tm.cancel(task.id);
      await c.tm.wait(task.id);
    },
  ));

test('番号が正しくない・重なっているときは、作業を始められず失敗（main は無傷）', () =>
  withApp(
    {
      projects: {
        alpha: { title: 'a', app: { kind: 'web', port: 9999 } },
        beta: { title: 'b', app: { kind: 'web', port: 8810 } },
        gamma: { title: 'g', app: { kind: 'web', port: 8810 } },
      },
    },
    async (c) => {
      const before = git(c.env.repoDir, 'rev-parse', 'HEAD');
      const a = await c.start('alpha');
      assert.equal(a.state, 'failed');
      assert.match(a.result, /app\.port が正しくありません/);
      const g = await c.start('gamma');
      assert.equal(g.state, 'failed');
      assert.match(g.result, /ほかのプロジェクト（beta）/);
      assert.equal(git(c.env.repoDir, 'rev-parse', 'HEAD'), before);
      assert.equal(git(c.env.repoDir, 'status', '--porcelain'), '');
      assert.equal(c.claude().length, 0);
    },
  ));

test('ひな形が無ければ、わかりやすく失敗する。変な名前の作業は作れない', () =>
  withApp(async (c) => {
    const { env } = c;
    git(env.repoDir, 'rm', '-rq', 'portal/template');
    await rm(path.join(env.repoDir, 'portal', 'template'), { recursive: true, force: true });
    git(env.repoDir, 'commit', '-q', '-m', 'no template');
    const t = await c.start();
    assert.equal(t.state, 'failed');
    assert.match(t.result, /ひな形が見つかりません/);
    await assert.rejects(
      c.tm.create({ project: '../x', instruction: 'a' }),
      /名前が正しくありません/,
    );
  }));

test('ポータル自身の作業は今のまま：合言葉を除かず、portal/src で動き、置き場は releases、--app は付かない', () =>
  withApp({ write: 'portal/src/value.txt' }, async (c) => {
    const { tm, p, env } = c;
    const task = await c.start('portal', '直す');
    assert.equal(task.state, 'trial', task.result);
    assert.equal(task.appPort, null);
    assert.ok(
      c.npm().every((n) => n.secret === true && n.cwd.endsWith(path.join('portal', 'src'))),
    );
    assert.equal(git(env.repoDir, 'log', '-1', '--format=%s', `task/${task.id}`), '[portal] 直す');
    assert.equal(statSync(path.join(p('work'), `${task.id}-data`)).isDirectory(), true);
    assert.equal((await c.trialJson()).token, true);
    await tm.reflect(task.id);
    for (let i = 0; i < 100 && tm.get(task.id).state === 'releasing'; i++) {
      await new Promise((res) => setTimeout(res, 100));
      await tm.refresh();
    }
    assert.equal(tm.get(task.id).state, 'done');
    const [rel] = lines(p('release.log'));
    assert.equal(rel.releases, p('releases'));
    assert.deepEqual(rel.extra, []);
    assert.equal(tm.view(tm.get(task.id), 'h:1').appUrl, null);
  }));

test('PORTAL_RELEASE_CMD に {project} があれば、その位置に入れる（足さない）', () =>
  withApp(async (c) => {
    c.tm.releaseCmd = [
      process.execPath,
      fakeRelease,
      '{repo}',
      '{releases}',
      '成功',
      '--x={project}',
    ];
    const task = await c.start();
    await c.tm.reflect(task.id);
    for (let i = 0; i < 100 && c.tm.get(task.id).state === 'releasing'; i++) {
      await new Promise((res) => setTimeout(res, 100));
      await c.tm.refresh();
    }
    const [rel] = lines(c.p('release.log'));
    assert.deepEqual(rel.extra, ['--x=alpha']);
  }));

// src を持つアプリを用意して、seed.js の中身（あれば）を置く
function prepareSrc(env, seed) {
  const src = path.join(env.repoDir, 'projects', 'alpha', 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(
    path.join(src, 'server.js'),
    readFileSync(path.join(env.repoDir, 'portal', 'src', 'server.js')),
  );
  writeFileSync(path.join(src, 'value.txt'), 'good');
  writeFileSync(path.join(src, 'package.json'), '{"scripts":{"test":"true","lint":"true"}}');
  if (seed !== undefined) writeFileSync(path.join(src, 'seed.js'), seed);
  git(env.repoDir, 'add', '-A');
  git(env.repoDir, 'commit', '-q', '-m', 'alpha src');
}

const SEED_OK =
  "require('node:fs').writeFileSync(process.env.APP_DATA_DIR + '/sample.json', '[1]');";
const appProjects = { alpha: { title: 'アルファ', app: { kind: 'web', port: 8813 } } };

test('seed.js があれば、試作の前に試作用の置き場へサンプルデータを入れる', () =>
  withApp({ projects: appProjects }, async (c) => {
    prepareSrc(c.env, SEED_OK);
    const task = await c.start();
    assert.equal(task.state, 'trial', task.result);
    const e = await c.trialJson();
    assert.deepEqual(readdirSync(e.APP_DATA_DIR), ['sample.json']);
    assert.ok(task.log.some((l) => l.includes('サンプルデータを入れました')));
    await c.tm.cancel(task.id);
    await c.tm.wait(task.id);
  }));

test('seed.js が無ければ、何も動かさず記録も残さない', () =>
  withApp({ projects: appProjects }, async (c) => {
    prepareSrc(c.env);
    const task = await c.start();
    assert.equal(task.state, 'trial', task.result);
    const e = await c.trialJson();
    assert.deepEqual(readdirSync(e.APP_DATA_DIR), []);
    assert.ok(!task.log.some((l) => l.includes('サンプルデータ')));
    await c.tm.cancel(task.id);
    await c.tm.wait(task.id);
  }));

test('seed.js が失敗しても、試作は空のまま起動し、記録に末尾の出力が残る', () =>
  withApp({ projects: appProjects }, async (c) => {
    prepareSrc(c.env, "console.error('こわれた'); process.exit(1);");
    const task = await c.start();
    assert.equal(task.state, 'trial', task.result);
    assert.ok(
      task.log.some(
        (l) => l.includes('サンプルデータを入れられませんでした') && l.includes('こわれた'),
      ),
    );
    assert.deepEqual(readdirSync((await c.trialJson()).APP_DATA_DIR), []);
    await c.tm.cancel(task.id);
    await c.tm.wait(task.id);
  }));

test('反映では seed.js を動かさない', () =>
  withApp({ projects: appProjects }, async (c) => {
    const mark = c.p('seed-count.txt');
    prepareSrc(c.env, `require('node:fs').appendFileSync(${JSON.stringify(mark)}, 'x');`);
    const task = await c.start();
    assert.equal(task.state, 'trial', task.result);
    assert.equal(readFileSync(mark, 'utf8'), 'x');
    await c.tm.reflect(task.id);
    for (let i = 0; i < 100 && c.tm.get(task.id).state === 'releasing'; i++) {
      await new Promise((res) => setTimeout(res, 100));
      await c.tm.refresh();
    }
    assert.equal(c.tm.get(task.id).state, 'done');
    assert.equal(readFileSync(mark, 'utf8'), 'x');
  }));

test('直す担当・PM への説明に seed.js の決まりが入っている。ポータルには入らない', () => {
  const app = fixTarget('alpha');
  for (const s of [agentSystem(app), agentRules(app)]) {
    assert.match(s, /src\/seed\.js/);
    assert.match(s, /二重に入れない/);
    assert.match(s, /1〜2 か月/);
  }
  assert.ok(!agentSystem(fixTarget('portal')).includes('seed.js'));
  assert.ok(!agentRules(fixTarget('portal')).includes('seed.js'));
  const args = buildArgs({ text: 'a', name: 'alpha', repoDir: '/r', dataDir: '/d' });
  assert.ok(args.join('\n').includes('seed.js のサンプルデータ入りで起動する'));
});
