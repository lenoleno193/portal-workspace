import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeGitEnv, startServer, request, login, freePort, waitFor } from './helper.js';
import { loadWishes } from '../wishes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeClaude = path.join(here, 'fake-claude.js');
const fakeNpm = path.join(here, 'fake-npm.js');
const fakeRelease = path.join(here, 'fake-release.js');

const WISH_REPLY = '提案です。\n[要望]\n夜は画面を暗くする\n[/要望]';

async function withServer(fn, { reply = WISH_REPLY } = {}) {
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
  // 同じ名前の欄を複数送れるよう、[名前, 値] の並びでも渡せる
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
  const status = async (project = 'portal') =>
    JSON.parse((await get(`/projects/${project}/pm/status`)).text);
  const wishes = (project = 'portal') => loadWishes(env.dataDir, project);
  try {
    await fn({ env, get, post, status, wishes });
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

const addDirect = (post, project, text) => post(`/projects/${project}/wishes/add`, { text });

test('ポータル以外でも、要望をためる・見る・消すはできるが、まとめて作るは断る', () =>
  withServer(async ({ get, post, wishes }) => {
    assert.equal((await addDirect(post, 'alpha', 'ボタンを大きく')).status, 302);
    assert.equal((await addDirect(post, 'alpha', '色を変える')).status, 302);
    const page = await get('/projects/alpha/wishes');
    assert.equal(page.status, 200);
    assert.match(page.text, /ボタンを大きく/);
    assert.match(page.text, /このプロジェクトの直す担当は、設定を書いたら使えます/);
    assert.ok(!page.text.includes('まとめて作る'));
    const list = await wishes('alpha');
    assert.equal(list.length, 2);

    const make = await post('/projects/alpha/wishes/make', [['id', list[0].id]]);
    assert.equal(make.status, 400);
    assert.match(make.text, /設定を書いたら使えます/);
    assert.deepEqual(
      (await wishes('alpha')).map((w) => w.state),
      ['saved', 'saved'],
    );
    assert.deepEqual(await wishes('portal'), []); // ほかのプロジェクトには入らない

    const del = await post('/projects/alpha/wishes/delete', { del: list[0].id });
    assert.equal(del.status, 302);
    assert.deepEqual(
      (await wishes('alpha')).map((w) => w.text),
      ['色を変える'],
    );
    // 長すぎる・空は断り、入れた文章は残す
    const long = await addDirect(post, 'alpha', 'あ'.repeat(501));
    assert.equal(long.status, 400);
    assert.match(long.text, /500 文字/);
    assert.equal((await addDirect(post, 'alpha', '  ')).status, 400);
    assert.equal((await get('/projects/nothing/wishes')).status, 404);
  }));

test('まとめて作る → 確認待ち → 本番に反映 → 済（要望の画面から）', () =>
  withServer(async ({ get, post, status, wishes, env }) => {
    for (const t of ['ボタンを大きく', '色を変える', '残す要望'])
      await addDirect(post, 'portal', t);
    const [a, b] = await wishes();
    const none = await post('/projects/portal/wishes/make', {});
    assert.equal(none.status, 400);
    assert.match(none.text, /選んでください/);

    const made = await post('/projects/portal/wishes/make', [
      ['id', a.id],
      ['id', b.id],
    ]);
    assert.equal(made.status, 302);
    assert.equal(made.headers.location, '/projects/portal/wishes');
    const s = await waitFor(async () => {
      const x = await status();
      return x.task?.state === 'trial' ? x : null;
    });
    assert.match(
      s.task.instruction,
      /^要望 2 件をまとめて直す\n\n1\. ボタンを大きく\n2\. 色を変える$/,
    );
    // 画面の状態が先に変わるので、要望の更新を待つ
    await waitFor(async () => (await wishes())[0].state === 'waiting');
    assert.deepEqual(
      (await wishes()).map((w) => w.state),
      ['waiting', 'waiting', 'saved'],
    );
    assert.equal((await wishes())[0].taskId, s.task.id);

    // 動いている間は、もう 1 つは作れない
    const busy = await post('/projects/portal/wishes/make', [['id', (await wishes())[2].id]]);
    assert.equal(busy.status, 409);
    assert.equal((await wishes())[2].state, 'saved');

    const page = (await get('/projects/portal/wishes')).text;
    assert.match(page, /本番に反映/);
    assert.match(page, /確認待ち/);
    const reflect = await post(`/projects/portal/task/${s.task.id}/reflect`, {
      from: '/projects/portal/wishes',
    });
    assert.equal(reflect.status, 302);
    assert.equal(reflect.headers.location, '/projects/portal/wishes');
    await waitFor(async () => (await wishes())[0].state === 'done');
    const list = await wishes();
    assert.deepEqual(
      list.map((w) => w.state),
      ['done', 'done', 'saved'],
    );
    assert.ok(list[0].doneAt);
    assert.equal(readFileSync(path.join(env.repoDir, 'portal', 'src', 'value.txt'), 'utf8'), 'new');
    // 作業の記録に、閉じた枠で出る
    const after = (await get('/projects/portal/wishes')).text;
    assert.match(after, /<details class="prevtask" data-id="[^"]+"><summary>[^<]*反映した/);
    assert.ok(!after.includes('<details open'));
  }));

test('やめると、要望は「ためた」に戻る。相談の画面には終わった作業の札を出さない', () =>
  withServer(async ({ get, post, status, wishes }) => {
    await addDirect(post, 'portal', 'ボタンを大きく');
    const [w] = await wishes();
    await post('/projects/portal/wishes/make', [['id', w.id]]);
    const s = await waitFor(async () => {
      const x = await status();
      return x.task?.state === 'trial' ? x : null;
    });
    const stop = await post(`/projects/portal/task/${s.task.id}/cancel`, {
      from: '/projects/portal/wishes',
    });
    assert.equal(stop.status, 302);
    assert.equal(stop.headers.location, '/projects/portal/wishes');
    const [back] = await wishes();
    assert.equal(back.state, 'saved');
    assert.equal(back.taskId, null);
    const pmPage = (await get('/projects/portal/pm')).text;
    assert.ok(!pmPage.includes('class="card task"'));
    assert.match(pmPage, /href="\/projects\/portal\/wishes"/);
    assert.match((await get('/projects/alpha')).text, /href="\/projects\/alpha\/wishes"/);
    assert.match((await get('/projects/portal/wishes')).text, /やめた/);
  }));

test('相談から足す：[要望] は記録に残るが札は出ず、足せて、二度は足せない', () =>
  withServer(async ({ get, post, status, wishes }) => {
    for (const project of ['alpha', 'portal']) {
      const r = await post(`/projects/${project}/pm`, { text: '夜が眩しい' });
      assert.equal(r.status, 302);
      const s = await waitFor(async () => {
        const x = await status(project);
        return !x.running && x.messages.length >= 3 ? x : null;
      });
      assert.equal(s.messages[1].text, '提案です。');
      const item = s.messages[2];
      assert.equal(item.kind, 'wish');
      assert.equal(item.text, '夜は画面を暗くする');
      assert.ok(
        !s.messages
          .map((m) => m.text)
          .join('')
          .includes('[要望]'),
      );
      // 前の作りの要望の札は、記録だけ残して出さない
      assert.ok(!s.chatHtml.includes('夜は画面を暗くする'));
      assert.ok(!s.chatHtml.includes('要望に足す'));

      const add = await post(`/projects/${project}/pm/wish`, { index: '2' });
      assert.equal(add.status, 302);
      const list = await wishes(project);
      assert.equal(list.length, 1);
      assert.equal(list[0].text, '夜は画面を暗くする');
      assert.equal(list[0].source, 'pm');
      // 足した札は出さない（会話の記録は残る）
      const after = await status(project);
      assert.ok(!after.chatHtml.includes('夜は画面を暗くする'));
      assert.equal(after.messages[2].text, '夜は画面を暗くする');
      const again = await post(`/projects/${project}/pm/wish`, { index: '2' });
      assert.equal(again.status, 400);
      assert.equal((await wishes(project)).length, 1);
      assert.match((await get(`/projects/${project}/wishes`)).text, /夜は画面を暗くする/);
    }
    const bad = await post('/projects/alpha/pm/wish', { index: '0' });
    assert.equal(bad.status, 400);
  }));

const REQUEST_REPLY = '直します。\n[依頼]\n本文に [要望] と書いても読み違えない\n[/依頼]';

test('依頼の札：塊の中の [要望] を読み違えず、「要望に足す」で本文をそのまま保存し、もう片方は押せない', () =>
  withServer(
    async ({ post, status, wishes }) => {
      await post('/projects/portal/pm', { text: '直して' });
      const s = await waitFor(async () => {
        const x = await status();
        return !x.running && x.messages.length >= 3 ? x : null;
      });
      assert.equal(s.messages.length, 3);
      assert.equal(s.messages[2].kind, 'request');
      assert.equal(s.messages[2].text, '本文に [要望] と書いても読み違えない');
      assert.match(s.chatHtml, /直す担当に頼む/);
      assert.match(s.chatHtml, /要望に足す/);

      const add = await post('/projects/portal/pm/wish', { index: '2' });
      assert.equal(add.status, 302);
      const [w] = await wishes();
      assert.equal(w.text, '本文に [要望] と書いても読み違えない');
      assert.equal(w.source, 'pm');
      // 足した札は消え、頼むことも二度足すこともできない。会話の記録は残る
      const after = await status();
      assert.ok(!after.chatHtml.includes('読み違えない'));
      assert.equal(after.messages[2].text, '本文に [要望] と書いても読み違えない');
      assert.equal((await post('/projects/portal/pm/request', { index: '2' })).status, 400);
      assert.equal((await post('/projects/portal/pm/wish', { index: '2' })).status, 400);
      assert.equal((await wishes()).length, 1);

      // 2 つ目の札：頼んだら、要望には足せない。やめると札は消える
      await post('/projects/portal/pm', { text: 'もう 1 つ' });
      const s2 = await waitFor(async () => {
        const x = await status();
        return !x.running && x.messages.length >= 6 ? x : null;
      });
      assert.equal(s2.messages[5].kind, 'request');
      assert.equal((await post('/projects/portal/pm/request', { index: '5' })).status, 302);
      const asked = await status();
      assert.match(asked.chatHtml, /頼みました/);
      assert.equal((await post('/projects/portal/pm/wish', { index: '5' })).status, 400);
      assert.equal((await wishes()).length, 1);
      await post(`/projects/portal/task/${asked.task.id}/cancel`);
      const gone = await waitFor(async () => {
        const x = await status();
        return x.task?.active ? null : x;
      });
      assert.ok(!gone.chatHtml.includes('読み違えない'));
      assert.equal(gone.messages[5].taskId, asked.task.id);
    },
    { reply: REQUEST_REPLY },
  ));

test('依頼の札：却下すると印が保存されて札が出ず、頼む・足す・もう一度却下はできない。足した札も却下できない', () =>
  withServer(
    async ({ post, status, wishes }) => {
      await post('/projects/portal/pm', { text: '直して' });
      const s = await waitFor(async () => {
        const x = await status();
        return !x.running && x.messages.length >= 3 ? x : null;
      });
      assert.match(s.chatHtml, /action="\/projects\/portal\/pm\/reject"/);
      assert.equal((await post('/projects/portal/pm/reject', { index: '2' })).status, 302);
      const after = await status();
      assert.ok(Number.isFinite(Date.parse(after.messages[2].rejectedAt)));
      assert.equal(after.messages[2].text, '本文に [要望] と書いても読み違えない');
      assert.ok(!after.chatHtml.includes('読み違えない'));
      for (const action of ['reject', 'request', 'wish']) {
        assert.equal((await post(`/projects/portal/pm/${action}`, { index: '2' })).status, 400);
      }
      assert.equal((await wishes()).length, 0);
      // 話の札ではない番号・無い番号も却下できない
      assert.equal((await post('/projects/portal/pm/reject', { index: '0' })).status, 400);
      assert.equal((await post('/projects/portal/pm/reject', { index: '99' })).status, 400);

      // 要望に足した札は、却下できない
      await post('/projects/portal/pm', { text: 'もう 1 つ' });
      await waitFor(async () => {
        const x = await status();
        return !x.running && x.messages.length >= 6 ? x : null;
      });
      assert.equal((await post('/projects/portal/pm/wish', { index: '5' })).status, 302);
      assert.equal((await post('/projects/portal/pm/reject', { index: '5' })).status, 400);
      assert.equal((await wishes()).length, 1);
    },
    { reply: REQUEST_REPLY },
  ));

test('要望の画面の様子見：/wishes/status が 5 つの部分を返す', () =>
  withServer(async ({ get, post }) => {
    await addDirect(post, 'alpha', 'ボタンを大きく');
    const r = await get('/projects/alpha/wishes/status');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /json/);
    const s = JSON.parse(r.text);
    assert.match(s.savedHtml, /ボタンを大きく/);
    assert.equal(s.goingHtml, '');
    assert.match(s.taskHtml, /進んでいる作業はありません/);
    assert.match(s.doneHtml, /まだありません/);
    assert.match(s.recordsHtml, /まだありません/);
    assert.equal(s.task, null);
    assert.equal((await get('/projects/nothing/wishes/status')).status, 404);
    assert.equal((await post('/projects/alpha/wishes/status', {})).status, 404);
  }));
