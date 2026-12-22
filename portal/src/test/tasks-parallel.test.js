// プロジェクトをまたいだ並行の試験。偽の claude・npm・release と、一時の git リポジトリを使う
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TaskManager, parsePorts } from '../tasks.js';
import { makeAppEnv, freePort } from './helper.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeClaude = path.join(here, 'fake-claude.js');
const fakeNpm = path.join(here, 'fake-npm.js');
const fakeRelease = path.join(here, 'fake-release.js');

const NAMES = ['alpha', 'beta', 'gamma'];
const projects = Object.fromEntries(NAMES.map((n) => [n, { title: n, app: { kind: 'web' } }]));

const localStamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

async function withTasks(o, fn) {
  const env = await makeAppEnv({ projects });
  const ports = [];
  for (let i = 0; i < (o.ports ?? 2); i++) ports.push(await freePort());
  const p = (name) => path.join(env.root, name);
  const childEnv = {
    ...process.env,
    FAKE_TASK_MODE: 'ok',
    FAKE_TASK_WRITE: NAMES.map((n) => `projects/${n}/src/value.txt`).join(','),
    FAKE_CONTENT: 'new-value',
  };
  const make = () =>
    new TaskManager({
      repoDir: env.repoDir,
      dataDir: env.dataDir,
      workDir: p('work'),
      claudeBin: fakeClaude,
      npmBin: fakeNpm,
      push: false,
      env: childEnv,
      trialPorts: ports,
      maxTasks: o.maxTasks,
      releasesDir: p('releases'),
      appReleasesDir: p('app-releases'),
      releaseCmd: [process.execPath, fakeRelease, '{repo}', '{releases}', o.release ?? 'なし'],
    });
  const tm = make();
  const up = async (port) => {
    try {
      return (await (await fetch(`http://127.0.0.1:${port}/health`)).text()) === 'ok';
    } catch {
      return false;
    }
  };
  // 反映の結果（成功の行）を、そのプロジェクトの履歴に書く
  const finishRelease = (manager, task) =>
    appendFileSync(
      path.join(p('app-releases'), task.project, 'history.log'),
      `${localStamp()} [release] 成功: x-${task.releaseSha} が返事をしました\n`,
    );
  try {
    await fn({ tm, make, ports, up, p, finishRelease });
  } finally {
    tm.close();
    for (const t of tm.tasks.values()) await tm.cancel(t.id).catch(() => {});
    await env.cleanup();
  }
}

const startTask = async (tm, project) => {
  const r = await tm.create({ project, instruction: `${project} を直してください` });
  assert.equal(r.busy, false, r.message);
  await tm.wait(r.task.id);
  return r.task;
};

test('parsePorts：範囲・並び・読めない指定', () => {
  assert.deepEqual(parsePorts('8801-8804'), [8801, 8802, 8803, 8804]);
  assert.deepEqual(parsePorts('8801, 8805'), [8801, 8805]);
  assert.deepEqual(parsePorts('8804-8801'), []);
  assert.deepEqual(parsePorts('abc'), []);
  assert.deepEqual(parsePorts(undefined), []);
});

test('別のプロジェクトなら 2 つ同時に動く。同じプロジェクトと 3 つ目は理由つきで断る', () =>
  withTasks({}, async ({ tm, ports, up }) => {
    const a = await startTask(tm, 'alpha');
    const b = await startTask(tm, 'beta');
    assert.equal(a.state, 'trial', a.result);
    assert.equal(b.state, 'trial', b.result);
    // 試作の番号は重ならず、それぞれの試作が動いている
    assert.notEqual(a.trialPort, b.trialPort);
    assert.deepEqual([a.trialPort, b.trialPort].sort(), [...ports].sort());
    assert.ok((await up(a.trialPort)) && (await up(b.trialPort)));
    assert.equal(tm.view(a, 'pi.local:8800').trialUrl, `http://pi.local:${a.trialPort}/`);
    assert.equal(tm.view(b, 'pi.local:8800').trialUrl, `http://pi.local:${b.trialPort}/`);

    const same = await tm.create({ project: 'alpha', instruction: '同じプロジェクト' });
    assert.equal(same.busy, true);
    assert.equal(same.message, 'このプロジェクトでは、作業が動いています');
    const third = await tm.create({ project: 'gamma', instruction: '3 つ目' });
    assert.equal(third.busy, true);
    assert.equal(
      third.message,
      '同時に動かせる作業は 2 つまでです。終わってから頼むか、要望に足してください',
    );
    assert.equal(tm.tasks.size, 2);
    assert.equal(tm.activeFor('alpha').id, a.id);
    assert.equal(tm.activeFor('gamma'), null);

    // やめると、自分の試作だけが止まって番号が返る。もう片方は動いたまま
    assert.deepEqual(await tm.cancel(a.id), { ok: true });
    assert.ok(!(await up(a.trialPort)));
    assert.ok(await up(b.trialPort));
    const c = await startTask(tm, 'gamma');
    assert.equal(c.state, 'trial', c.result);
    assert.equal(c.trialPort, a.trialPort);
  }));

test('試作の番号がすべて使われているときは、理由を出して失敗にする', () =>
  withTasks({ ports: 1 }, async ({ tm }) => {
    const a = await startTask(tm, 'alpha');
    assert.equal(a.state, 'trial', a.result);
    const b = await startTask(tm, 'beta');
    assert.equal(b.state, 'failed');
    assert.match(b.result, /試作の番号（\d+）がすべて使われています/);
    assert.equal(tm.get(a.id).state, 'trial'); // 先の試作は止まらない
    assert.equal(tm.takenPorts.size, 1);
  }));

test('反映は全体で 1 つずつ：ほかが反映中なら順番待ちになり、終わると自動で始まる', () =>
  withTasks({}, async ({ tm, up, finishRelease }) => {
    const a = await startTask(tm, 'alpha');
    const b = await startTask(tm, 'beta');
    assert.equal((await tm.reflect(a.id)).ok, true);
    assert.equal(tm.get(a.id).state, 'releasing');
    assert.equal((await tm.reflect(b.id)).ok, true);
    assert.equal(tm.get(b.id).state, 'queued');
    const v = tm.view(tm.get(b.id));
    assert.equal(v.label, '反映の順番待ち');
    assert.ok(v.active && !v.canReflect && v.canCancel);
    assert.ok(await up(b.trialPort), '順番待ちの間も、試作は動いたまま');
    assert.ok(!(await up(a.trialPort)));

    mkdirSync(path.join(tm.appReleasesDir, 'alpha'), { recursive: true });
    finishRelease(tm, tm.get(a.id));
    await tm.refresh();
    assert.equal(tm.get(a.id).state, 'done');
    assert.equal(tm.get(b.id).state, 'releasing'); // 自動で次が始まった
    assert.ok(tm.get(b.id).releaseSha);
    assert.ok(!(await up(b.trialPort)));
    assert.equal(tm.takenPorts.size, 0);
  }));

test('順番待ちの作業をやめると、列から外れる', () =>
  withTasks({}, async ({ tm }) => {
    const a = await startTask(tm, 'alpha');
    const b = await startTask(tm, 'beta');
    await tm.reflect(a.id);
    await tm.reflect(b.id);
    assert.deepEqual(await tm.cancel(b.id), { ok: true });
    assert.equal(tm.get(b.id).state, 'cancelled');
    assert.deepEqual(tm.releaseQueue, []);
  }));

test('再起動：途中の作業（試作・順番待ち）は失敗にし、反映中は結果を読む。順番待ちは動かさない', () =>
  withTasks({ maxTasks: 3, ports: 3 }, async ({ tm, make, finishRelease }) => {
    const a = await startTask(tm, 'alpha');
    const b = await startTask(tm, 'beta');
    const c = await startTask(tm, 'gamma');
    await tm.reflect(a.id);
    await tm.reflect(b.id); // 順番待ち
    assert.equal(tm.get(b.id).state, 'queued');
    assert.equal(tm.get(c.id).state, 'trial');

    const again = make(); // 前のポータルが落ちて、別のポータルが起動した想定
    await again.ready();
    for (const id of [b.id, c.id]) {
      assert.equal(again.get(id).state, 'failed');
      assert.match(again.get(id).result, /再起動/);
    }
    assert.equal(again.get(a.id).state, 'releasing');
    mkdirSync(path.join(again.appReleasesDir, 'alpha'), { recursive: true });
    finishRelease(again, again.get(a.id));
    await again.refresh();
    assert.equal(again.get(a.id).state, 'done');
    assert.equal(again.get(b.id).state, 'failed'); // 再起動で失敗にした順番待ちは始まらない
    again.close();
  }));
