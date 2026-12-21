// 試作での試し実行（作業の札の「実行」）の試験。偽の npm・claude と、一時の git リポジトリを使う
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeAppEnv, startServer, request, login, freePort, waitFor } from './helper.js';
import { loadChat } from '../chats.js';
import { agentSystem, agentRules, fixTarget } from '../target.js';
import { buildArgs } from '../pm.js';
import { taskCardHtml } from '../views.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeClaude = path.join(here, 'fake-claude.js');
const fakeNpm = path.join(here, 'fake-npm.js');
const fakeRelease = path.join(here, 'fake-release.js');

const IMG1 = '20260101-000000-abcdef01.png';
const IMG2 = '20260101-000001-abcdef02.jpg';
const WITH_TRY = JSON.stringify({ name: 'a', scripts: { test: 'true', lint: 'true', try: 'x' } });
const NO_TRY = JSON.stringify({ name: 'a', scripts: { test: 'true', lint: 'true' } });
const projects = { alpha: { title: 'アルファ', app: { kind: 'web', port: 8813 } } };

async function withTry({ pkg = WITH_TRY, tryTimeoutMs } = {}, fn) {
  const env = await makeAppEnv({ projects });
  const trialPort = await freePort();
  const npmLog = path.join(env.root, 'npm.log');
  const pmEnv = {
    ...process.env,
    CLAUDE_CODE_OAUTH_TOKEN: 'secret-token',
    ANTHROPIC_API_KEY: 'secret-key',
    PORTAL_COOKIE: 'secret-cookie',
    PORTAL_DATA_DIR: '/real/data',
    FAKE_NPM_LOG: npmLog,
    FAKE_REPLY: '直します。\n[依頼]\nvalue.txt を new にする。\n[/依頼]',
    FAKE_TASK_WRITE: 'projects/alpha/src/package.json',
    FAKE_CONTENT: pkg,
  };
  const srv = await startServer({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    claudeBin: fakeClaude,
    push: false,
    pmEnv,
    taskOptions: {
      workDir: path.join(env.root, 'work'),
      npmBin: fakeNpm,
      trialPort,
      tryTimeoutMs,
      releasesDir: path.join(env.root, 'releases'),
      appReleasesDir: path.join(env.root, 'app-releases'),
      releaseCmd: [process.execPath, fakeRelease, '{repo}', '{releases}', '成功'],
    },
  });
  const cookie = await login(srv.port);
  const get = (p) => request(srv.port, { path: p, headers: { Cookie: cookie } });
  const post = (p, fields = {}) => {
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
      },
      body,
    });
  };
  const status = async () => JSON.parse((await get('/projects/alpha/pm/status')).text);
  const calls = () =>
    existsSync(npmLog)
      ? readFileSync(npmLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
          .filter((c) => c.tryArgs)
      : [];
  // 画像を置き場に入れ、依頼 → 試作で確認待ちまで進める
  const uploads = path.join(env.dataDir, 'uploads', 'alpha');
  mkdirSync(uploads, { recursive: true });
  for (const n of [IMG1, IMG2]) writeFileSync(path.join(uploads, n), 'img');
  const begin = async () => {
    await post('/projects/alpha/pm', { text: '作りたい' });
    await waitFor(async () => (await status()).messages.some((m) => m.kind === 'request'));
    const idx = (await status()).messages.findIndex((m) => m.kind === 'request');
    await post('/projects/alpha/pm/request', { index: String(idx), from: '' });
    const s = await waitFor(async () => {
      const x = await status();
      return x.task?.state === 'trial' ? x : null;
    });
    return s.task.id;
  };
  const setMode = (id, mode) => {
    const dir = path.join(env.root, 'work', id, 'projects', 'alpha', 'src');
    writeFileSync(path.join(dir, 'try-mode.txt'), mode);
  };
  try {
    await fn({ env, srv, get, post, status, calls, begin, setMode, pmEnv, uploads });
  } finally {
    const s = await status().catch(() => null);
    if (s?.running) await post('/projects/alpha/pm/cancel').catch(() => {});
    if (s?.task?.active && s.task.canCancel) {
      await post(`/projects/alpha/task/${s.task.id}/cancel`).catch(() => {});
      await waitFor(async () => !(await status()).task?.active).catch(() => {});
    }
    await srv.close();
    await env.cleanup();
  }
}

const tryUrl = (id, action = 'try') => `/projects/alpha/task/${id}/${action}`;

test('実行の欄：try があるときだけ出る。画像は小さな見本とチェック', () =>
  withTry({}, async (c) => {
    const id = await c.begin();
    const s = await c.status();
    assert.match(s.taskHtml, /<h4>実行<\/h4>/);
    assert.match(s.taskHtml, new RegExp(`action="${tryUrl(id)}"`));
    assert.match(s.taskHtml, new RegExp(`name="image" value="${IMG1}"`));
    assert.match(s.taskHtml, new RegExp(`src="/projects/alpha/uploads/${IMG2}"`));
    assert.ok(!s.taskHtml.includes('PM に送信')); // 結果が出るまでは出さない
  }));

test('実行の欄：try が無いアプリには出ない。実行の窓口も断る', () =>
  withTry({ pkg: NO_TRY }, async (c) => {
    const id = await c.begin();
    assert.ok(!(await c.status()).taskHtml.includes('<h4>実行</h4>'));
    const r = await c.post(tryUrl(id), {});
    assert.equal(r.status, 409);
    assert.equal(c.calls().length, 0);
  }));

test('実行の欄：ポータル自身の作業と、試作より前・あとの作業には出ない', () => {
  const t = {
    id: 'x',
    project: 'portal',
    instruction: 'a',
    state: 'trial',
    label: '試作で確認待ち',
    active: true,
    elapsedSec: 0,
    log: [],
    try: null,
  };
  assert.ok(!taskCardHtml(t, { from: '' }).includes('<h4>実行</h4>'));
  const t2 = {
    ...t,
    project: 'alpha',
    try: { images: [], running: false, busy: false, result: null },
  };
  assert.match(taskCardHtml(t2, { from: '' }), /<h4>実行<\/h4>/);
});

test('引数：選んだ画像の絶対の場所だけを配列で渡す（シェルを通さない）。選ばずにも動く', () =>
  withTry({}, async (c) => {
    const id = await c.begin();
    const r = await c.post(tryUrl(id), [
      ['image', IMG1],
      ['image', IMG2],
    ]);
    assert.equal(r.status, 302);
    await waitFor(() => c.calls().length === 1);
    assert.deepEqual(c.calls()[0].tryArgs, [
      path.join(c.uploads, IMG1),
      path.join(c.uploads, IMG2),
    ]);
    await waitFor(async () => (await c.status()).task.try.result);
    await c.post(tryUrl(id), {});
    await waitFor(() => c.calls().length === 2);
    assert.deepEqual(c.calls()[1].tryArgs, []);
  }));

test('引数：決まった形でない名前・無い画像・5 枚以上は断り、動かさない', () =>
  withTry({}, async (c) => {
    const id = await c.begin();
    for (const bad of ['../x.png', 'a b.png', '$(id).png', `${IMG1};ls`, '/etc/passwd', 'x.png']) {
      const r = await c.post(tryUrl(id), [['image', bad]]);
      assert.equal(r.status, 409, bad);
      assert.match(r.text, /画像の名前が正しくありません/);
    }
    const none = await c.post(tryUrl(id), [['image', '20260101-000002-abcdef03.png']]);
    assert.equal(none.status, 409);
    assert.match(none.text, /選んだ画像が見つかりません/);
    const many = [1, 2, 3, 4, 5].map((n) => ['image', `20260101-00000${n}-abcdef0${n}.png`]);
    const over = await c.post(tryUrl(id), many);
    assert.equal(over.status, 409);
    assert.match(over.text, /画像は 4 枚までです/);
    assert.equal(c.calls().length, 0);
    assert.equal((await c.status()).task.try.busy, false); // 断ったあとは、また押せる
  }));

test('環境：試作用の置き場と HOME・PATH だけ。合言葉・PORTAL_ の値・本物のデータの置き場は渡さない', () =>
  withTry({}, async (c) => {
    const id = await c.begin();
    await c.post(tryUrl(id), {});
    await waitFor(() => c.calls().length === 1);
    const call = c.calls()[0];
    assert.equal(call.appDataDir, path.join(c.env.root, 'work', `${id}-data`));
    assert.equal(call.secret, false);
    assert.deepEqual(call.portalKeys, []);
    assert.equal(call.home, process.env.HOME);
    assert.equal(call.hasPath, true);
  }));

test('結果：出力・時間・終わり方を保存して札に出す。何度でも実行でき、最後の結果を出す。記録にも残る', () =>
  withTry({}, async (c) => {
    const id = await c.begin();
    await c.post(tryUrl(id), [['image', IMG1]]);
    const s = await waitFor(async () => {
      const x = await c.status();
      return x.task.try.result ? x : null;
    });
    assert.equal(s.task.try.result.label, '成功');
    assert.match(s.taskHtml, /<pre class="tryout">try-out [^<]*abcdef01\.png\ntry-err\n<\/pre>/);
    assert.match(s.taskHtml, /結果：成功（\d+ 秒、画像 1 枚）/);
    assert.match(s.taskHtml, /PM に送信/);
    assert.ok(s.task.log.some((l) => l.includes('試し実行をしました（画像 1 枚）：成功')));
    const saved = JSON.parse(readFileSync(path.join(c.env.dataDir, 'tasks', `${id}.json`), 'utf8'));
    assert.equal(saved.tryResult.end, 'ok');
    assert.equal(saved.tryResult.images, 1);
    // 失敗も、もう 1 度の実行で上書きされる
    c.setMode(id, 'fail');
    await c.post(tryUrl(id), {});
    const f = await waitFor(async () => {
      const x = await c.status();
      return x.task.try.result?.label === '失敗' ? x : null;
    });
    assert.match(f.taskHtml, /結果：失敗（\d+ 秒、画像 0 枚）/);
  }));

test('結果：出力は末尾の 8000 文字まで', () =>
  withTry({}, async (c) => {
    const id = await c.begin();
    c.setMode(id, 'big');
    await c.post(tryUrl(id), {});
    const s = await waitFor(async () => {
      const x = await c.status();
      return x.task.try.result ? x : null;
    });
    const out = s.task.try.result.output;
    assert.equal(out.length, 8000);
    assert.ok(out.endsWith('END\ntry-err\n'));
  }));

test('時間切れ：5 分の上限で止め、終わり方は時間切れ。そのあとまた実行できる', () =>
  withTry({ tryTimeoutMs: 700 }, async (c) => {
    const id = await c.begin();
    c.setMode(id, 'slow');
    await c.post(tryUrl(id), {});
    const s = await waitFor(async () => {
      const x = await c.status();
      return x.task.try.result ? x : null;
    }, 10000);
    assert.equal(s.task.try.result.label, '時間切れ');
    assert.match(s.taskHtml, /結果：時間切れ/);
    assert.equal(s.task.try.busy, false);
    c.setMode(id, 'ok');
    await c.post(tryUrl(id), {});
    await waitFor(async () => (await c.status()).task.try.result?.label === '成功');
  }));

test('同時に 1 つ：動いている間は 2 つ目を断り、ボタンを押せなくする。作業をやめると止まる', () =>
  withTry({}, async (c) => {
    const id = await c.begin();
    c.setMode(id, 'slow');
    await c.post(tryUrl(id), {});
    const s = await waitFor(async () => {
      const x = await c.status();
      return x.task.try.running ? x : null;
    });
    assert.match(s.taskHtml, /<button class="btn sub sm" type="submit" disabled>実行<\/button>/);
    assert.match(s.taskHtml, /実行中…/);
    const second = await c.post(tryUrl(id), {});
    assert.equal(second.status, 409);
    assert.match(second.text, /ほかの試し実行が動いています/);
    await waitFor(() => c.calls().length === 1);
    assert.equal(c.calls().length, 1); // 2 つ目は動かしていない
    await c.post(`/projects/alpha/task/${id}/cancel`);
    await waitFor(async () => (await c.status()).task?.state !== 'trial');
  }));

test('PM に送信：持ち主の発言として会話に入り、PM が動く。考え中なら断る', () =>
  withTry({}, async (c) => {
    const id = await c.begin();
    const none = await c.post(tryUrl(id, 'try-send'), {});
    assert.equal(none.status, 409);
    assert.match(none.text, /送れる試し実行の結果がありません/);
    await c.post(tryUrl(id), [['image', IMG1]]);
    await waitFor(async () => (await c.status()).task.try.result);
    await waitFor(async () => !(await c.status()).running);
    const before = (await loadChat(c.env.dataDir, 'alpha')).messages.length;
    const r = await c.post(tryUrl(id, 'try-send'), {});
    assert.equal(r.status, 302);
    const chat = await loadChat(c.env.dataDir, 'alpha');
    const mine = chat.messages[before];
    assert.equal(mine.role, 'you');
    assert.ok(mine.text.startsWith(`試し実行の結果（作業 ${id}、画像 1 枚）`));
    assert.match(mine.text, /try-out .*abcdef01\.png/);
    await waitFor(async () => !(await c.status()).running);
    // PM が考え中のあいだは断る
    c.pmEnv.FAKE_MODE = 'slow';
    await c.post('/projects/alpha/pm', { text: 'もう 1 つ' });
    await waitFor(async () => (await c.status()).running);
    const busy = await c.post(tryUrl(id, 'try-send'), {});
    assert.equal(busy.status, 409);
    assert.match(busy.text, /PM の返事を待っています/);
    assert.equal(
      (await loadChat(c.env.dataDir, 'alpha')).messages.filter((m) =>
        m.text.startsWith('試し実行の結果'),
      ).length,
      1,
    );
  }));

test('ポータル自身の決まりには try が入らない', () => {
  assert.ok(!agentSystem(fixTarget('portal')).includes('try'));
  assert.ok(!agentRules(fixTarget('portal')).includes('try'));
});

test('直す担当・PM への説明に try の決まりが入っている', () => {
  const app = fixTarget('alpha');
  const rule = /src\/package\.json の try に、結果を画面に出すだけで保存しない試し用コマンド/;
  assert.match(agentSystem(app), rule);
  assert.match(agentRules(app), rule);
  assert.match(agentRules(app), /引数で画像の場所を受け取れるようにする/);
  const args = buildArgs({ text: 'a', name: 'alpha', repoDir: '/r', dataDir: '/d' });
  assert.ok(
    args
      .join('\n')
      .includes('依頼に try の用意を含め、試作で持ち主に作業の札の『実行』で試してもらう'),
  );
});
