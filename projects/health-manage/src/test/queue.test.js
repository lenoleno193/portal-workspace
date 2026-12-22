import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../app.js';
import { openDb } from '../db.js';
import { createPending, listPending } from '../pending.js';
import { withApp, PNG } from './helper.js';

const apptRead = {
  ok: true,
  kind: '予約票',
  date: '2026-12-03',
  provider: { name: 'テスト病院', kind: '病院' },
  appointments: [],
  fee: null,
  qr: { found: false, text: '' },
  seconds: 1,
};
const labRead = (items) => ({ ...apptRead, kind: '採血結果', items });
const item = (name) => ({
  name,
  value: '45',
  unit: 'U/L',
  low: 10,
  high: 40,
  judgement: '高い',
});

// 呼ばれた順に記録し、こちらが合図するまで終わらない偽の読み取り
function gatedReader() {
  const log = [];
  const gates = [];
  let active = 0;
  let maxActive = 0;
  const readImage = (file) =>
    new Promise((resolve) => {
      log.push(file);
      active++;
      maxActive = Math.max(maxActive, active);
      gates.push(() => {
        active--;
        resolve(apptRead);
      });
    });
  return { readImage, log, gates, max: () => maxActive };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

function seedTemplates(dir) {
  const db = openDb(dir);
  db.prepare("INSERT INTO providers (name, kind) VALUES ('テスト病院', '病院')").run();
  db.prepare("INSERT INTO lab_items (name, unit) VALUES ('AST', 'U/L')").run();
  db.prepare(
    "INSERT INTO templates (provider_id, paper_kind, fields) VALUES (1, '採血結果', ?)",
  ).run(JSON.stringify([{ name: 'AST', column: 'lab_item', labItemId: 1 }]));
  db.close();
}

const count = (dir, table) => {
  const db = openDb(dir);
  const n = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
  db.close();
  return n;
};

const labForm = (names) => ({
  kind: '採血結果',
  providerName: 'テスト病院',
  providerKind: '病院',
  date: '2026-12-03',
  i_name: names,
  i_value: names.map(() => '45'),
  i_unit: names.map(() => 'U/L'),
  i_low: names.map(() => '10'),
  i_high: names.map(() => '40'),
  i_judge: names.map(() => '高い'),
});

test('5 枚まとめて、全部すぐ送られ、裏で 1 枚ずつ順に読む', async () => {
  const g = gatedReader();
  await withApp({ readImage: g.readImage }, async ({ get, send, app }) => {
    const ids = [];
    for (let i = 0; i < 5; i++) {
      const r = await send(PNG, `p${i}.png`); // 読み取りを待たずに返事が来る
      assert.equal(r.status, 200);
      ids.push(JSON.parse(r.text).id);
    }
    await tick();
    // 同時に動くのは 1 つだけ。一覧に 1 枚ごとの状態が出る
    assert.equal(g.log.length, 1);
    let list = (await get('/uploads')).text;
    assert.match(list, /読み取り中/);
    assert.equal((list.match(/>待ち</g) ?? []).length, 4);
    for (let i = 0; i < 5; i++) {
      g.gates[i]();
      await tick();
    }
    await app.readIdle();
    assert.equal(g.max(), 1);
    assert.equal(g.log.length, 5);
    list = (await get('/uploads')).text;
    assert.equal((list.match(/読み取り済み　/g) ?? []).length, 5);
    assert.match(list, new RegExp(`href="/uploads/${ids[0]}"`));
  });
});

test('失敗は「再読み取り」でやり直せて、「削除」もできる', async () => {
  const results = [{ ok: false, error: '時間切れです' }];
  let i = 0;
  await withApp({ readImage: async () => results[i++] ?? apptRead }, async (t) => {
    const a = JSON.parse((await t.upload(PNG, 'a.png')).text);
    const list = (await t.get('/uploads')).text;
    assert.match(list, /失敗/);
    assert.match(list, /時間切れです/);
    assert.match(list, /再読み取り/);
    assert.equal((await t.postForm(`/uploads/${a.id}/retry`)).location, '/uploads');
    await t.app.readIdle();
    assert.match((await t.get('/uploads')).text, /読み取り済み/);
    const b = JSON.parse((await t.upload(PNG, 'b.png')).text);
    assert.equal((await t.postForm(`/uploads/${b.id}/delete`)).location, '/uploads');
    assert.equal(listPending(t.dataDir).length, 1);
  });
});

test('再起動のあと、読み取っていない画像を続きから読む', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'health-restart-'));
  try {
    for (const n of ['a', 'b']) {
      createPending(dir, { bytes: PNG, ext: 'png', originalName: `${n}.png`, purpose: 'upload' });
    }
    const files = [];
    const app = createAppServer({
      title: 't',
      dataDir: dir,
      readImage: async (f) => {
        files.push(f);
        return apptRead;
      },
    });
    await app.readIdle();
    assert.equal(files.length, 2);
    assert.equal(listPending(dir).filter((r) => r.read).length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('テンプレートが未登録の紙は、保存を押すと理由を出す', async () => {
  await withApp({ readImage: async () => apptRead }, async ({ postForm, upload, dataDir }) => {
    const a = JSON.parse((await upload(PNG)).text);
    const r = await postForm(`/uploads/${a.id}/save`, {
      kind: '予約票',
      providerName: 'テスト病院',
      providerKind: '病院',
      date: '2026-12-03',
    });
    assert.equal(r.status, 409);
    assert.match(r.text, /テンプレートが未登録です。テンプレート登録を先に行ってください/);
    assert.equal(count(dataDir, 'images'), 0);
  });
});

test('採血：保存した項目数と、保存しなかった項目・理由を出す', async () => {
  const read = labRead([item('AST'), item('未登録の項目')]);
  await withApp({ readImage: async () => read }, async ({ postForm, upload, dataDir }) => {
    seedTemplates(dataDir);
    const a = JSON.parse((await upload(PNG)).text);
    const r = await postForm(`/uploads/${a.id}/save`, labForm(['AST', '未登録の項目']));
    assert.equal(r.status, 200);
    assert.match(r.text, /保存した項目：1 件/);
    assert.match(r.text, /保存しなかった項目：1 件/);
    assert.match(r.text, /未登録の項目：テンプレートに項目がありません/);
    assert.equal(count(dataDir, 'lab_results'), 1);
  });
});

test('採血：全部が飛ばされるときは保存せず、項目を足す案内を出す', async () => {
  const read = labRead([item('未登録の項目')]);
  await withApp({ readImage: async () => read }, async ({ get, postForm, upload, dataDir }) => {
    seedTemplates(dataDir);
    const a = JSON.parse((await upload(PNG)).text);
    const r = await postForm(`/uploads/${a.id}/save`, labForm(['未登録の項目']));
    assert.equal(r.status, 400);
    assert.match(r.text, /保存しませんでした/);
    assert.match(r.text, /未登録の項目：テンプレートに項目がありません/);
    assert.match(r.text, /テンプレートに項目を足してください/);
    assert.equal(count(dataDir, 'images'), 0);
    assert.equal((await get(`/pending/${a.id}/photo`)).status, 200); // 画像は残る
  });
});
