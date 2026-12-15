import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, startServer, request, login } from './helper.js';
import { UsageMonitor, parseUsage, usageDisplay, jstText, USAGE_ARGS } from '../usage.js';
import { usageHtml } from '../views.js';

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');

const event = (five, seven) => {
  const w = {};
  if (five !== null) w.five_hour = { utilization: five, resetsAt: 1797341400, status: 'allowed' };
  if (seven !== null) w.seven_day = { utilization: seven, resetsAt: 1797760800, status: 'allowed' };
  return JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: w } });
};

// 偽の claude で動かす。時計は手で進める
async function withMonitor(fn, { fakeEnv = {}, ...rest } = {}) {
  const env = await makeEnv();
  const log = path.join(env.root, 'calls.log');
  writeFileSync(log, '');
  const clock = { t: 1_797_000_000_000 };
  const make = (extra = {}) =>
    new UsageMonitor({
      dataDir: env.dataDir,
      claudeBin: fake,
      env: { ...process.env, FAKE_LOG: log, ...fakeEnv },
      now: () => clock.t,
      ...rest,
      ...extra,
    });
  const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
  try {
    await fn({ make, clock, calls, env, log });
  } finally {
    await env.cleanup();
  }
}

test('出力から 2 つの枠を読む（壊れた行は飛ばす）', () => {
  const out = `ばらばら\n{こわれた\n${event(0.06, 0.224)}\n`;
  assert.deepEqual(parseUsage(out), {
    fiveHour: { pct: 6, resetsAt: 1797341400 },
    sevenDay: { pct: 22, resetsAt: 1797760800 },
  });
});

test('片方の枠だけでも読める。1 を超える値もそのまま。何も無ければ null', () => {
  assert.deepEqual(parseUsage(event(null, 1.2)), {
    fiveHour: null,
    sevenDay: { pct: 120, resetsAt: 1797760800 },
  });
  assert.equal(parseUsage('{"type":"result"}\n'), null);
  assert.equal(parseUsage(event(null, null)), null);
  assert.equal(
    parseUsage(
      '{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":"x"}}}}',
    ),
    null,
  );
});

test('呼び出しの引数は決めたとおり', () => {
  assert.ok(USAGE_ARGS.includes('stream-json'));
  assert.deepEqual(USAGE_ARGS.slice(0, 4), ['-p', '1', '--model', 'haiku']);
});

test('古ければ 1 回だけ呼び、値と usage.json ができる。2 分以内は呼ばない', async () => {
  await withMonitor(async ({ make, clock, calls, env }) => {
    const m = make();
    assert.equal(m.get().at, null);
    assert.equal(m.get().refreshing, true); // 同時には動かさない
    await m.wait();
    assert.equal(calls(), 1);
    const v = m.get();
    assert.equal(v.fiveHour.pct, 6);
    assert.equal(v.sevenDay.pct, 22);
    assert.equal(v.at, clock.t);
    assert.equal(
      JSON.parse(readFileSync(path.join(env.dataDir, 'usage.json'), 'utf8')).at,
      clock.t,
    );
    clock.t += 119_000;
    m.get();
    await m.wait();
    assert.equal(calls(), 1);
    clock.t += 2_000; // 2 分を過ぎた
    m.get();
    await m.wait();
    assert.equal(calls(), 2);
  });
});

test('終了コードが 0 でなくても、使用率の行があれば使う', async () => {
  await withMonitor(
    async ({ make }) => {
      const m = make();
      m.get();
      await m.wait();
      assert.equal(m.snapshot().failed, false);
      assert.equal(m.snapshot().sevenDay.pct, 22);
    },
    { fakeEnv: { FAKE_USAGE_EXIT: '1' } },
  );
});

test('失敗しても前の値を残し、2 分たつまでは呼び直さない', async () => {
  await withMonitor(async ({ make, clock, calls }) => {
    const m = make();
    m.get();
    await m.wait();
    m.env = { ...m.env, FAKE_USAGE: 'なにもない\n', FAKE_USAGE_EXIT: '1' };
    clock.t += 130_000;
    m.get();
    await m.wait();
    assert.equal(calls(), 2);
    const v = m.get(); // 2 分たつまでは呼ばない
    assert.equal(v.failed, true);
    assert.equal(v.fiveHour.pct, 6);
    assert.equal(v.at, clock.t - 130_000);
    for (let i = 0; i < 5; i++) {
      clock.t += 20_000;
      m.get();
      await m.wait();
    }
    assert.equal(calls(), 2);
    clock.t += 30_000; // 前の試みから 2 分たった
    m.get();
    await m.wait();
    assert.equal(calls(), 3);
    assert.equal(m.snapshot().fiveHour.pct, 6);
  });
});

test('手で更新するときは、前の試みから 15 秒以内なら呼ばない', async () => {
  await withMonitor(async ({ make, clock, calls }) => {
    const m = make();
    m.get();
    await m.wait();
    clock.t += 10_000;
    m.refresh();
    await m.wait();
    assert.equal(calls(), 1);
    clock.t += 6_000;
    assert.equal(m.refresh().refreshing, true);
    assert.equal(m.refresh().refreshing, true); // 動いている間は 2 つ目を始めない
    await m.wait();
    assert.equal(calls(), 2);
  });
});

test('リセットの時刻を過ぎた枠があれば、2 分たたなくても取り直す', async () => {
  await withMonitor(async ({ make, clock, calls }) => {
    const m = make({ now: () => clock.t });
    clock.t = 1797341400 * 1000 - 60_000;
    m.get();
    await m.wait();
    assert.equal(calls(), 1);
    clock.t += 20_000;
    m.get();
    await m.wait();
    assert.equal(calls(), 1);
    clock.t += 100_000; // 5 時間枠のリセットを過ぎた（前の試みから 2 分）
    m.get();
    await m.wait();
    assert.equal(calls(), 2);
  });
});

test('再起動しても前の値が出る。壊れた usage.json では落ちない', async () => {
  await withMonitor(async ({ make, clock, env }) => {
    const m = make();
    m.get();
    await m.wait();
    const again = make({ enabled: false });
    assert.equal(again.get().fiveHour.pct, 6);
    assert.equal(again.get().at, clock.t);
    for (const bad of ['{こわれ', '[]', '{"at":"x"}', '{"at":1,"fiveHour":{"pct":"a"}}', 'null']) {
      writeFileSync(path.join(env.dataDir, 'usage.json'), bad);
      assert.equal(make({ enabled: false }).get().at, null);
    }
  });
});

test('無効にすると呼ばない。閉じると動いている取り直しを止める', async () => {
  await withMonitor(async ({ make, calls }) => {
    const off = make({ enabled: false });
    off.get();
    off.refresh();
    assert.equal(calls(), 0);
  });
  await withMonitor(
    async ({ make }) => {
      const m = make();
      m.get();
      m.close();
      await m.wait();
      assert.equal(m.snapshot().at, null);
    },
    { fakeEnv: { FAKE_USAGE: '' } },
  );
});

test('画面に出す形：日本時間・あと何日・文言', () => {
  assert.equal(jstText(1797341400), '12/15 22:30');
  const nowMs = (1797760800 - (5 * 86400 + 3600)) * 1000;
  const snap = {
    fiveHour: { pct: 83, resetsAt: nowMs / 1000 + 600 },
    sevenDay: { pct: 22, resetsAt: 1797760800 },
    at: nowMs - 60_000,
    refreshing: false,
    failed: true,
  };
  const d = usageDisplay(snap, nowMs);
  assert.equal(d.windows[1].reset, `${jstText(1797760800)} にリセット（あと 5 日 1 時間）`);
  assert.equal(d.windows[1].used, '22% 使用');
  assert.equal(d.windows[0].used, '83% 使用（残り少なめ）');
  assert.equal(d.note, '1 分前の値');
  assert.equal(d.error, '取れませんでした。前の値を出しています');
  const none = usageDisplay(
    { fiveHour: null, sevenDay: null, at: null, refreshing: true, failed: false },
    nowMs,
  );
  assert.equal(none.windows[0].num, '–');
  assert.equal(none.note, '更新しています…');
});

test('見た目の印：80 未満は ok、80 は warn、95 は crit（文字でも分かる）', () => {
  const html = (pct) =>
    usageHtml(
      usageDisplay(
        {
          fiveHour: { pct, resetsAt: 1797341400 },
          sevenDay: null,
          at: 1,
          refreshing: false,
          failed: false,
        },
        1000,
      ),
    );
  assert.match(html(79), /gauge lv-ok/);
  assert.match(html(80), /gauge lv-warn/);
  assert.match(html(80), /残り少なめ/);
  assert.match(html(94), /gauge lv-warn/);
  assert.match(html(95), /gauge lv-crit/);
  assert.match(html(95), /もうすぐ上限/);
  assert.match(html(120), /stroke-dasharray="100 100"/);
  assert.match(html(120), /gauge lv-crit wide/);
});

// ---- サーバー越し ----

async function withServer(fn, fakeEnv = {}) {
  const env = await makeEnv();
  const log = path.join(env.root, 'calls.log');
  writeFileSync(log, '');
  const srv = await startServer({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    claudeBin: fake,
    push: false,
    pmEnv: { ...process.env, FAKE_LOG: log, ...fakeEnv },
    usageOptions: { enabled: true },
  });
  try {
    const cookie = await login(srv.port);
    const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
    await fn({ port: srv.port, cookie, calls });
  } finally {
    await srv.close();
    await env.cleanup();
  }
}

test('未ログインでは /usage にも /usage.js にも入れない', async () => {
  await withServer(async ({ port, calls }) => {
    for (const p of ['/usage', '/usage.js']) {
      const res = await request(port, { path: p });
      assert.equal(res.status, 302);
      assert.equal(res.headers.location, '/login');
    }
    const post = await request(port, {
      method: 'POST',
      path: '/usage/refresh',
      headers: { Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(post.status, 302);
    assert.equal(calls(), 0);
  });
});

test('ログイン後の画面にメーターがあり、ログイン画面には無い', async () => {
  await withServer(async ({ port, cookie }) => {
    const login = await request(port, { path: '/login' });
    assert.ok(!login.text.includes('id="usage"'));
    assert.ok(!login.text.includes('/usage.js'));
    const home = await request(port, { path: '/', headers: { Cookie: cookie } });
    assert.match(home.text, /id="usage"/);
    assert.match(home.text, /<script src="\/usage.js" defer>/);
    assert.ok(!home.text.includes('<!--usage-->'));
    const js = await request(port, { path: '/usage.js', headers: { Cookie: cookie } });
    assert.equal(js.status, 200);
    assert.match(js.headers['content-type'], /javascript/);
  });
});

test('/usage は今の値を返し、見ているときだけ取り直す', async () => {
  await withServer(async ({ port, cookie, calls }) => {
    const get = () => request(port, { path: '/usage', headers: { Cookie: cookie } });
    const first = JSON.parse((await get()).text);
    assert.equal(first.refreshing, true);
    assert.equal(first.windows[0].num, '–');
    for (let i = 0; i < 100 && calls() < 1; i++) await new Promise((r) => setTimeout(r, 50));
    let d;
    for (let i = 0; i < 100; i++) {
      d = JSON.parse((await get()).text);
      if (!d.refreshing) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(d.windows[0].num, '6');
    assert.equal(d.windows[1].num, '22');
    assert.equal(calls(), 1);
    const page = await request(port, { path: '/', headers: { Cookie: cookie } });
    assert.match(page.text, /data-f="num">22</);
    assert.equal(calls(), 1); // 新しい値なので呼ばない
  });
});

test('/usage/refresh：Origin なしは断り、あれば今すぐ返す', async () => {
  await withServer(async ({ port, cookie, calls }) => {
    const bad = await request(port, {
      method: 'POST',
      path: '/usage/refresh',
      headers: { Cookie: cookie },
    });
    assert.equal(bad.status, 403);
    assert.equal(calls(), 0);
    const ok = await request(port, {
      method: 'POST',
      path: '/usage/refresh',
      headers: { Cookie: cookie, Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.text).refreshing, true);
  });
});
