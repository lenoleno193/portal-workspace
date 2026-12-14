import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TaskManager, splitCommand, deniedPaths } from '../tasks.js';
import { makeGitEnv, git, freePort, waitFor } from './helper.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeClaude = path.join(here, 'fake-claude.js');
const fakeNpm = path.join(here, 'fake-npm.js');
const fakeRelease = path.join(here, 'fake-release.js');

// 偽物の claude・npm・release と、git の入った一時のリポジトリで作業を動かす
async function withTasks(opts, fn) {
  const o = typeof opts === 'function' ? {} : opts;
  const run = typeof opts === 'function' ? opts : fn;
  const env = await makeGitEnv();
  const log = path.join(env.root, 'fake.log');
  const trialPort = await freePort();
  const releasesDir = path.join(env.root, 'releases');
  const clock = { t: Date.now() };
  const childEnv = {
    ...process.env,
    FAKE_LOG: log,
    FAKE_TASK_MODE: o.mode ?? 'ok',
    FAKE_TASK_WRITE: o.write ?? 'portal/src/value.txt',
    ...(o.content ? { FAKE_CONTENT: o.content } : {}),
  };
  const make = () =>
    new TaskManager({
      repoDir: env.repoDir,
      dataDir: env.dataDir,
      workDir: path.join(env.root, 'work'),
      claudeBin: fakeClaude,
      npmBin: fakeNpm,
      push: false,
      env: childEnv,
      trialPort,
      releasesDir,
      releaseCmd: [process.execPath, fakeRelease, '{repo}', '{releases}', o.release ?? '成功'],
      now: () => clock.t,
      pollMs: o.pollMs,
    });
  const tm = make();
  const calls = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const trialUp = async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${trialPort}/health`);
      return (await r.text()) === 'ok';
    } catch {
      return false;
    }
  };
  const workPath = (id) => path.join(env.root, 'work', id);
  try {
    await run({ tm, make, env, calls, trialPort, trialUp, releasesDir, clock, workPath });
  } finally {
    // 試作が残っていれば止める（自分が起動したものだけ）
    tm.close();
    for (const t of tm.tasks.values()) await tm.cancel(t.id).catch(() => {});
    await env.cleanup();
  }
}

// history.log と同じ形（この PC の時刻）の日時
const localStamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const start = async (tm, instruction = '画面の文言を直してください\n2 行目') => {
  const r = await tm.create({ project: 'portal', instruction });
  assert.equal(r.busy, false);
  await tm.wait(r.task.id);
  return r.task;
};

// 片付いていること：作業場所・枝・試作用の置き場が残っていない
function assertCleaned(env, workPath, task) {
  assert.ok(!existsSync(workPath(task.id)), '作業場所が残っています');
  assert.ok(!existsSync(`${workPath(task.id)}-data`), '試作用の置き場が残っています');
  assert.equal(git(env.repoDir, 'branch', '--list', 'task/*'), '');
  assert.equal(git(env.repoDir, 'worktree', 'list').split('\n').length, 1);
}

test('splitCommand：引用符で囲んだ部分は 1 つの引数にする', () => {
  assert.deepEqual(splitCommand('sudo run --x=1 "C:/Program Files/a b" z'), [
    'sudo',
    'run',
    '--x=1',
    'C:/Program Files/a b',
    'z',
  ]);
});

test('直す → 確かめる → 試作 → 反映 → 反映した（portal/src だけがコミットされる）', () =>
  withTasks(
    { write: 'portal/src/value.txt,outside.txt', content: 'new-value' },
    async ({ tm, env, calls, trialPort, trialUp, workPath }) => {
      const task = await start(tm);
      assert.equal(task.state, 'trial', task.result);
      assert.ok(await trialUp(), '試作が返事をしません');
      const v = tm.view(task, 'pi.local:8800');
      assert.equal(v.trialUrl, `http://pi.local:${trialPort}/`);
      assert.equal(v.label, '試作で確認待ち');
      assert.ok(v.canReflect && v.canCancel);

      // 直す担当への呼び出し
      const [args] = calls();
      assert.equal(args[0], '-p');
      assert.match(args[1], /画面の文言を直してください/);
      assert.ok(args.includes('sonnet'));
      // 書き込みの許可は作業場所の絶対の場所（cd されてもずれない）
      const edit = args.find((a) => a.startsWith('Edit('));
      assert.match(edit, /^Edit\(\/\/.*\/portal\/src\/\*\*\)$/);
      assert.ok(args.includes('Bash(npm test:*)'));
      assert.ok(args.includes('--append-system-prompt'));
      assert.match(args[args.indexOf('--append-system-prompt') + 1], /あなたは直す担当/);

      // 枝のコミットは portal/src だけ。件名は指示の 1 行目
      const branch = `task/${task.id}`;
      assert.equal(
        git(env.repoDir, 'show', '--name-only', '--format=', branch),
        'portal/src/value.txt',
      );
      assert.equal(
        git(env.repoDir, 'log', '-1', '--format=%s', branch),
        '[portal] 画面の文言を直してください',
      );
      // 保存されている
      const saved = JSON.parse(
        readFileSync(path.join(env.dataDir, 'tasks', `${task.id}.json`), 'utf8'),
      );
      assert.equal(saved.state, 'trial');
      assert.ok(saved.log.length > 3);

      // 反映
      const r = await tm.reflect(task.id);
      assert.equal(r.ok, true);
      assert.equal(
        readFileSync(path.join(env.repoDir, 'portal', 'src', 'value.txt'), 'utf8'),
        'new-value',
      );
      assert.ok(!existsSync(path.join(env.repoDir, 'outside.txt')));
      assert.ok(!(await trialUp()), '反映のときに試作が止まっていません');
      // 偽の release が history.log に成功の行を書くのを待つ
      await waitFor(async () => {
        await tm.refresh();
        return tm.get(task.id).state === 'done';
      });
      assert.match(tm.get(task.id).result, /本番に反映しました/);
      assertCleaned(env, workPath, task);
    },
  ));

test('同時に動かす作業は 1 つだけ。やめると片付く', () =>
  withTasks({ mode: 'slow' }, async ({ tm, env, workPath }) => {
    const first = await tm.create({ project: 'portal', instruction: 'ゆっくりな作業' });
    assert.equal(first.busy, false);
    await waitFor(() => tm.get(first.task.id).state === 'fixing');
    const second = await tm.create({ project: 'portal', instruction: '2 つ目' });
    assert.equal(second.busy, true);
    assert.equal(second.task.id, first.task.id);
    assert.equal(tm.tasks.size, 1);

    const t0 = Date.now();
    assert.deepEqual(await tm.cancel(first.task.id), { ok: true });
    await tm.wait(first.task.id);
    assert.ok(Date.now() - t0 < 10000, '遅い直す担当が止まっていません');
    assert.equal(tm.get(first.task.id).state, 'cancelled');
    assertCleaned(env, workPath, first.task);
    // やめたあとは、次の作業を頼める
    const third = await tm.create({ project: 'portal', instruction: '3 つ目' });
    assert.equal(third.busy, false);
    await tm.cancel(third.task.id);
    await tm.wait(third.task.id);
  }));

test('変更が無ければ「変更がありませんでした」で失敗し、片付く', () =>
  withTasks({ write: '' }, async ({ tm, env, workPath, trialUp }) => {
    const task = await start(tm);
    assert.equal(task.state, 'failed');
    assert.match(task.result, /変更がありませんでした/);
    assert.ok(!(await trialUp()));
    assertCleaned(env, workPath, task);
  }));

test('portal/src の外だけが変わったときも、変更なしで失敗する', () =>
  withTasks({ write: 'outside.txt' }, async ({ tm }) => {
    const task = await start(tm);
    assert.equal(task.state, 'failed');
    assert.match(task.result, /変更がありませんでした/);
  }));

test('直す担当が失敗したら失敗にする', () =>
  withTasks({ mode: 'fail' }, async ({ tm, env, workPath }) => {
    const task = await start(tm);
    assert.equal(task.state, 'failed');
    assert.match(task.result, /直す担当の呼び出しに失敗しました/);
    assertCleaned(env, workPath, task);
  }));

test('1 回目はテストが落ちる：失敗の出力を付けて 1 回だけ（--resume で）やり直す', () =>
  withTasks({ mode: 'badfirst' }, async ({ tm, calls }) => {
    const task = await start(tm);
    assert.equal(task.state, 'trial', task.result);
    const c = calls();
    assert.equal(c.length, 2);
    assert.ok(!c[0].includes('--resume'));
    assert.equal(c[1][c[1].indexOf('--resume') + 1], 'sess-1');
    assert.match(c[1][1], /npm test が通りませんでした/);
    assert.match(c[1][1], /value\.txt に bad が入っています/);
  }));

test('やり直しても通らなければ失敗（直す担当を呼ぶのは 2 回まで）', () =>
  withTasks({ content: 'bad' }, async ({ tm, calls, env, workPath }) => {
    const task = await start(tm);
    assert.equal(task.state, 'failed');
    assert.match(task.result, /やり直しても直りませんでした/);
    assert.equal(calls().length, 2);
    assertCleaned(env, workPath, task);
  }));

test('lint が落ちたときも同じようにやり直す', () =>
  withTasks({ content: 'lint-ng' }, async ({ tm, calls }) => {
    const task = await start(tm);
    assert.equal(task.state, 'failed');
    assert.match(task.result, /npm run lint が通りませんでした/);
    assert.equal(calls().length, 2);
  }));

test('試作の確認待ちでやめると、試作が止まって片付く', () =>
  withTasks(async ({ tm, env, trialUp, workPath }) => {
    const task = await start(tm);
    assert.equal(task.state, 'trial');
    assert.ok(await trialUp());
    assert.deepEqual(await tm.cancel(task.id), { ok: true });
    assert.equal(tm.get(task.id).state, 'cancelled');
    assert.ok(!(await trialUp()));
    assertCleaned(env, workPath, task);
    assert.equal((await tm.cancel(task.id)).ok, false); // 終わったものは、やめられない
  }));

test('試作の確認待ちの間も、ほかの作業は頼めない', () =>
  withTasks(async ({ tm }) => {
    const task = await start(tm);
    assert.equal(task.state, 'trial');
    const r = await tm.create({ project: 'portal', instruction: 'もう 1 つ' });
    assert.equal(r.busy, true);
  }));

test('main とぶつかったら、マージをやめて元に戻し、失敗にする', () =>
  withTasks({ content: 'task-side' }, async ({ tm, env, workPath, trialUp }) => {
    const task = await start(tm);
    assert.equal(task.state, 'trial');
    // 作業の間に、main の同じ場所が書き換わった
    writeFileSync(path.join(env.repoDir, 'portal', 'src', 'value.txt'), 'main-side');
    git(env.repoDir, 'commit', '-q', '-am', 'main を変える');
    const r = await tm.reflect(task.id);
    assert.equal(r.ok, false);
    assert.equal(tm.get(task.id).state, 'failed');
    assert.match(tm.get(task.id).result, /元に戻しました/);
    assert.equal(git(env.repoDir, 'status', '--porcelain'), '');
    assert.ok(!existsSync(path.join(env.repoDir, '.git', 'MERGE_HEAD')));
    assert.equal(
      readFileSync(path.join(env.repoDir, 'portal', 'src', 'value.txt'), 'utf8'),
      'main-side',
    );
    assert.ok(!(await trialUp()));
    assertCleaned(env, workPath, task);
  }));

test('反映の結果：失敗の行があれば「失敗（前の版に戻しました）」', () =>
  withTasks({ release: '失敗' }, async ({ tm, env, workPath }) => {
    const task = await start(tm);
    assert.equal((await tm.reflect(task.id)).ok, true);
    await waitFor(async () => {
      await tm.refresh();
      return tm.get(task.id).state === 'failed';
    });
    assert.match(tm.get(task.id).result, /失敗（前の版に戻しました）/);
    assertCleaned(env, workPath, task);
  }));

test('反映の結果が 5 分たっても見つからなければ「結果が分かりません」。古い行は数えない', () =>
  withTasks({ release: 'なし' }, async ({ tm, env, workPath, releasesDir, clock }) => {
    const task = await start(tm);
    assert.equal((await tm.reflect(task.id)).ok, true);
    // 反映より前の時刻で、同じ番号の成功の行があっても、読まない
    const sha = tm.get(task.id).releaseSha;
    mkdirSync(releasesDir, { recursive: true });
    appendFileSync(
      path.join(releasesDir, 'history.log'),
      `2020-01-01 00:00:00 [release] 成功: old-${sha} が返事をしました\n`,
    );
    await tm.refresh();
    assert.equal(tm.get(task.id).state, 'releasing');
    assert.equal(tm.view(tm.get(task.id)).canCancel, false);
    assert.equal((await tm.cancel(task.id)).ok, false);
    clock.t += 5 * 60 * 1000 + 1000;
    await tm.refresh();
    assert.equal(tm.get(task.id).state, 'failed');
    assert.match(tm.get(task.id).result, /結果が分かりません。記録を見てください/);
    assertCleaned(env, workPath, task);
  }));

test('ポータルが再起動しても、反映中の作業は history.log から結果を読む', () =>
  withTasks({ release: 'なし' }, async ({ tm, make, env, releasesDir, workPath }) => {
    const task = await start(tm);
    assert.equal((await tm.reflect(task.id)).ok, true);
    const sha = tm.get(task.id).releaseSha;
    // 新しいポータルが起動して、保存された作業を読む
    const again = make();
    await again.ready();
    assert.equal(again.get(task.id).state, 'releasing');
    mkdirSync(releasesDir, { recursive: true });
    appendFileSync(
      path.join(releasesDir, 'history.log'),
      `${localStamp()} [release] 成功: x-${sha} が返事をしました\n`,
    );
    await again.refresh();
    assert.equal(again.get(task.id).state, 'done');
    assertCleaned(env, workPath, task);
  }));

test('再起動したとき、途中で止まった作業は失敗にして片付ける', () =>
  withTasks({ mode: 'slow' }, async ({ tm, make, env, workPath }) => {
    const r = await tm.create({ project: 'portal', instruction: '途中の作業' });
    await waitFor(() => tm.get(r.task.id).state === 'fixing');
    const again = make(); // 前のポータルが落ちて、別のポータルが起動した想定
    await again.ready();
    assert.equal(again.get(r.task.id).state, 'failed');
    assert.match(again.get(r.task.id).result, /再起動/);
    await tm.cancel(r.task.id);
    await tm.wait(r.task.id);
    assert.ok(!existsSync(workPath(r.task.id)));
    void env;
  }));

test('許可が下りなかった操作を、出力から取り出す', () => {
  const out = JSON.stringify({
    permission_denials: [{ tool_name: 'Edit', tool_input: { file_path: '/w/portal/src/a.js' } }],
  });
  assert.deepEqual(deniedPaths(out), ['Edit /w/portal/src/a.js']);
  assert.deepEqual(deniedPaths('JSON ではない'), []);
});

test('反映中は、誰も画面を開いていなくても、後から書かれた「成功」を数秒以内に拾う', () =>
  withTasks({ release: 'なし', pollMs: 50 }, async ({ tm, env, releasesDir, workPath }) => {
    const task = await start(tm);
    assert.equal((await tm.reflect(task.id)).ok, true);
    assert.equal(tm.get(task.id).state, 'releasing');
    assert.ok(tm.watcher, '反映中は見回りが動いている');
    const sha = tm.get(task.id).releaseSha;
    mkdirSync(releasesDir, { recursive: true });
    appendFileSync(
      path.join(releasesDir, 'history.log'),
      `${localStamp()} [release] 成功: x-${sha} が返事をしました\n`,
    );
    await waitFor(() => tm.get(task.id).state === 'done', 3000);
    await waitFor(() => tm.watcher === null, 3000);
    assertCleaned(env, workPath, task);
  }));

test('起動時に反映中の作業があれば、見回りが始まり、close で止まる', () =>
  withTasks({ release: 'なし' }, async ({ tm, make, env }) => {
    const task = await start(tm);
    assert.equal((await tm.reflect(task.id)).ok, true);
    tm.close();
    assert.equal(tm.watcher, null);
    const again = make();
    await again.ready();
    assert.ok(again.watcher);
    again.close();
    assert.equal(again.watcher, null);
    void env;
  }));
