import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PmRunner, buildArgs, parseOutput, docsRelPath, LOGIN_MESSAGE } from '../pm.js';
import { agentSystem, fixTarget } from '../target.js';
import { loadChat } from '../chats.js';
import { makeEnv } from './helper.js';

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

async function withRunner(
  fn,
  { mode = 'ok', write = '', push = false, timeoutMs, prepare = initGit } = {},
) {
  const env = await makeEnv();
  const log = path.join(env.root, 'calls.log');
  if (prepare) await prepare(env);
  const runner = new PmRunner({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    claudeBin: fake,
    push,
    timeoutMs,
    env: { ...process.env, FAKE_MODE: mode, FAKE_LOG: log, FAKE_WRITE: write },
  });
  const calls = async () =>
    (await readFile(log, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  try {
    await fn(runner, env, calls);
  } finally {
    await env.cleanup();
  }
}

// 資料フォルダの外にも変更が置いてある、git のリポジトリを作る
async function initGit(env) {
  const { repoDir } = env;
  git(repoDir, 'init', '-q', '-b', 'main');
  git(repoDir, 'config', 'user.name', 'tester');
  git(repoDir, 'config', 'user.email', 'tester@example.com');
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-q', '-m', '最初');
}

test('資料フォルダ：ポータルは portal/docs、ほかは projects/<名前>/docs', () => {
  assert.equal(docsRelPath('portal'), 'portal/docs');
  assert.equal(docsRelPath('alpha'), 'projects/alpha/docs');
});

test('引数：--resume は会話の番号があるときだけ。allowedTools は資料フォルダに限る', () => {
  const first = buildArgs({ text: 'こんにちは', name: 'alpha', from: '/projects/alpha' });
  assert.deepEqual(first.slice(0, 7), [
    '-p',
    'こんにちは',
    '--output-format',
    'json',
    '--model',
    'opus',
    '--append-system-prompt',
  ]);
  assert.ok(!first.includes('--resume'));
  const second = buildArgs({ text: 'つづき', name: 'alpha', from: '', sessionId: 'abc' });
  assert.equal(second[second.indexOf('--resume') + 1], 'abc');
  const tools = first.slice(first.indexOf('--allowedTools') + 1);
  assert.deepEqual(tools, [
    'Read',
    'Glob',
    'Grep',
    'Edit(projects/alpha/docs/**)',
    'Write(projects/alpha/docs/**)',
  ]);
  const prompt = first[first.indexOf('--append-system-prompt') + 1];
  assert.match(prompt, /プロジェクト「alpha」の PM/);
  // repoDir があれば、絶対の場所の形（「//」で始まる）にする
  const abs = buildArgs({ text: 'x', name: 'alpha', from: '', repoDir: '/home/u/repo' });
  const edit = abs.find((x) => x.startsWith('Edit('));
  assert.match(edit, /^Edit\(\/\/.*home\/u\/repo\/projects\/alpha\/docs\/\*\*\)$/);
  assert.match(prompt, /common\/rules\.md/);
  assert.match(prompt, /「\/projects\/alpha」を見ています/);
  assert.equal(buildArgs({ text: '-x', name: 'a', from: '' })[1], ' -x');
});

test('画面の文言：PM と直す担当（ポータル用・Web アプリ用）の説明に、読む先が入っている', () => {
  const pm = buildArgs({ text: 'x', name: 'alpha', from: '' });
  assert.ok(
    pm[pm.indexOf('--append-system-prompt') + 1].includes(
      '直す担当への指示や試作の相談で画面の文言を決めるときは、common/rules.md の『画面の文言』に従ってください',
    ),
  );
  const line =
    '画面のボタン・見出しの文言は、common/rules.md の『画面の文言』に従ってください（一般的なアプリと同じ短い言葉。例：追加・削除・保存）';
  assert.ok(agentSystem(fixTarget('portal')).includes(line));
  assert.ok(agentSystem(fixTarget('alpha')).includes(line));
});

test('出力の読み取り：成功・ログイン切れ・ほかの失敗を見分ける', () => {
  const ok = parseOutput({
    code: 0,
    stdout: JSON.stringify({ is_error: false, result: 'やあ', session_id: 's1' }),
    stderr: '',
  });
  assert.deepEqual(ok, { ok: true, text: 'やあ', sessionId: 's1' });
  for (const msg of [
    'OAuth token has expired',
    'Please authenticate',
    'API Error: 401',
    'Please run /login',
  ]) {
    const r = parseOutput({
      code: 1,
      stdout: JSON.stringify({ is_error: true, result: msg }),
      stderr: '',
    });
    assert.equal(r.login, true, msg);
    assert.equal(r.text, LOGIN_MESSAGE);
  }
  const other = parseOutput({ code: 2, stdout: '', stderr: 'disk full\n' });
  assert.equal(other.ok, false);
  assert.ok(!other.login);
  assert.match(other.text, /失敗しました（終了コード 2）：disk full/);
});

test('2 回目から --resume が付き、会話が保存される', () =>
  withRunner(async (runner, env, calls) => {
    await runner.start('alpha', '1 つ目', '/projects/alpha');
    assert.equal(runner.status('alpha').running, true);
    await runner.wait('alpha');
    assert.equal(runner.status('alpha').running, false);
    await runner.start('alpha', '2 つ目');
    await runner.wait('alpha');
    const [c1, c2] = await calls();
    assert.ok(!c1.includes('--resume'));
    assert.equal(c2[c2.indexOf('--resume') + 1], 'sess-1');
    assert.equal(c1[1], '1 つ目');
    const chat = await loadChat(env.dataDir, 'alpha');
    assert.equal(chat.sessionId, 'sess-1');
    assert.deepEqual(
      chat.messages.map((m) => [m.role, m.text]),
      [
        ['you', '1 つ目'],
        ['pm', '返事：1 つ目'],
        ['you', '2 つ目'],
        ['pm', '返事：2 つ目'],
      ],
    );
    assert.ok(chat.messages.every((m) => !Number.isNaN(Date.parse(m.at))));
    // 保存の途中の一時ファイルが残らない
    const names = (await import('node:fs')).readdirSync(path.join(env.dataDir, 'chats'));
    assert.deepEqual(names, ['alpha.json']);
  }));

test('同じプロジェクトでは同時に 2 つ動かさない。別のプロジェクトは動く', () =>
  withRunner(
    async (runner, env, calls) => {
      assert.deepEqual(await runner.start('alpha', '遅いほう'), { busy: false });
      assert.deepEqual(await runner.start('alpha', '割り込み'), { busy: true });
      assert.deepEqual(await runner.start('portal', '別のプロジェクト'), { busy: false });
      // 2 つとも起動して記録を書くのを待ってから止める
      for (let i = 0; i < 100 && (await calls()).length < 2; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(runner.cancel('alpha'), true);
      assert.equal(runner.cancel('portal'), true);
      await runner.wait('alpha');
      await runner.wait('portal');
      const sent = (await calls()).map((c) => c[1]).sort();
      assert.deepEqual(sent, ['別のプロジェクト', '遅いほう']);
      const chat = await loadChat(env.dataDir, 'alpha');
      assert.ok(!chat.messages.some((m) => m.text === '割り込み'));
    },
    { mode: 'slow' },
  ));

test('中止：動いている子プロセスだけを止め、会話に残る。そのあとまた送れる', () =>
  withRunner(
    async (runner, env) => {
      const started = Date.now();
      await runner.start('alpha', '待つ');
      assert.equal(runner.cancel('portal'), false); // 動いていないものは何もしない
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(runner.cancel('alpha'), true);
      await runner.wait('alpha');
      assert.ok(Date.now() - started < 10000, '30 秒待たずに止まる');
      const chat = await loadChat(env.dataDir, 'alpha');
      assert.equal(chat.messages.at(-1).text, '中止しました。');
      assert.equal(chat.sessionId, null);
      assert.equal(runner.status('alpha').running, false);
      assert.deepEqual(await runner.start('alpha', 'もう一度'), { busy: false });
      runner.cancel('alpha');
      await runner.wait('alpha');
    },
    { mode: 'slow' },
  ));

test('時間切れ：決めた時間で止めて、会話に書く', () =>
  withRunner(
    async (runner, env) => {
      await runner.start('alpha', '待つ');
      await runner.wait('alpha');
      const chat = await loadChat(env.dataDir, 'alpha');
      assert.match(chat.messages.at(-1).text, /時間切れです/);
    },
    { mode: 'slow', timeoutMs: 400 },
  ));

test('ログイン切れとほかの失敗は、別の文で会話に出る', async () => {
  await withRunner(
    async (runner, env) => {
      await runner.start('alpha', 'こんにちは');
      await runner.wait('alpha');
      const chat = await loadChat(env.dataDir, 'alpha');
      assert.equal(chat.messages.at(-1).text, LOGIN_MESSAGE);
      assert.equal(chat.sessionId, null);
    },
    { mode: 'login' },
  );
  await withRunner(
    async (runner, env) => {
      await runner.start('alpha', 'こんにちは');
      await runner.wait('alpha');
      const chat = await loadChat(env.dataDir, 'alpha');
      assert.match(chat.messages.at(-1).text, /失敗しました（終了コード 1）：something broke/);
    },
    { mode: 'fail' },
  );
});

test('claude が見つからないときも、失敗として会話に出る', () =>
  withRunner(async (runner, env) => {
    runner.claudeBin = path.join(env.root, 'no-such-claude');
    await runner.start('alpha', 'こんにちは');
    await runner.wait('alpha');
    const chat = await loadChat(env.dataDir, 'alpha');
    assert.match(chat.messages.at(-1).text, /PM の呼び出しに失敗しました/);
  }));

test('書き戻し：資料フォルダだけを add・commit し、外の変更は入れない', () =>
  withRunner(
    async (runner, env) => {
      // 資料フォルダの外：未追跡のファイルと、すでに add 済みの変更
      await writeFile(path.join(env.repoDir, 'projects', 'alpha', 'outside.txt'), '外');
      await writeFile(path.join(env.repoDir, 'projects', 'alpha', 'secret.txt'), '変更');
      git(env.repoDir, 'add', 'projects/alpha/secret.txt');
      await runner.start('alpha', '資料を直して');
      await runner.wait('alpha');

      const files = git(env.repoDir, 'show', '--name-only', '--format=%s', 'HEAD')
        .trim()
        .split('\n')
        .filter(Boolean);
      assert.equal(files[0], '[alpha] PM が資料を更新');
      assert.deepEqual(files.slice(1).sort(), [
        'projects/alpha/docs/new.md',
        'projects/alpha/docs/note.md',
      ]);
      const status = git(env.repoDir, 'status', '--porcelain');
      assert.match(status, /outside\.txt/); // 外のものは残っている
      assert.match(status, /^M {2}projects\/alpha\/secret\.txt/m); // add 済みのまま、コミットされない
      const chat = await loadChat(env.dataDir, 'alpha');
      const note = chat.messages.at(-1);
      assert.equal(note.kind, 'note');
      assert.match(note.text, /^資料を更新しました：.*new\.md/);
      assert.match(note.text, /note\.md/);
    },
    {
      write: 'projects/alpha/docs/new.md,projects/alpha/docs/note.md,projects/alpha/outside2.txt',
    },
  ));

test('書き戻し：資料に変わりが無ければ何もしない', () =>
  withRunner(async (runner, env) => {
    const before = git(env.repoDir, 'rev-parse', 'HEAD');
    await runner.start('alpha', 'ただの質問');
    await runner.wait('alpha');
    assert.equal(git(env.repoDir, 'rev-parse', 'HEAD'), before);
    const chat = await loadChat(env.dataDir, 'alpha');
    assert.equal(chat.messages.length, 2);
  }));

test('書き戻し：push する。失敗したら会話に出る', () =>
  withRunner(
    async (runner, env) => {
      const remote = path.join(env.root, 'remote.git');
      await mkdir(remote);
      git(remote, 'init', '-q', '--bare');
      git(env.repoDir, 'remote', 'add', 'origin', remote);
      git(env.repoDir, 'push', '-q', '-u', 'origin', 'main');
      await runner.start('alpha', '1');
      await runner.wait('alpha');
      assert.equal(
        git(remote, 'log', '-1', '--format=%s', 'main').trim(),
        '[alpha] PM が資料を更新',
      );
      let chat = await loadChat(env.dataDir, 'alpha');
      assert.equal(chat.messages.at(-1).text, '資料を更新しました：new.md');

      git(env.repoDir, 'remote', 'set-url', 'origin', path.join(env.root, 'gone.git'));
      runner.env = { ...runner.env, FAKE_WRITE: 'projects/alpha/docs/second.md' };
      await runner.start('alpha', '2');
      await runner.wait('alpha');
      chat = await loadChat(env.dataDir, 'alpha');
      assert.match(chat.messages.at(-1).text, /second\.md。ただし push に失敗しました/);
    },
    { push: true, write: 'projects/alpha/docs/new.md' },
  ));
