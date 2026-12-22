import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { parseReviewForm, findDuplicate } from '../review.js';
import { withApp, PNG } from './helper.js';

const base = (extra) => ({
  ok: true,
  provider: { name: 'テスト病院', kind: '病院' },
  qr: { found: false, text: '' },
  seconds: 1,
  ...extra,
});
const apptRead = base({
  kind: '予約票',
  date: '2026-12-03',
  appointments: [{ date: '2027-03-01', time: '10:00', department: '内科', note: '診察' }],
  fee: 1500,
});
const labRead = base({
  kind: '採血結果',
  date: '2026-12-03',
  items: [
    { name: 'AST', value: '45', unit: 'U/L', low: 10, high: 40, judgement: '高い' },
    { name: '選ばなかった項目', value: '1', unit: '', low: null, high: null, judgement: 'なし' },
  ],
});

// 順番に返す偽の読み取り
const sequence = (list) => {
  let i = 0;
  return async () => list[i++];
};

// テスト病院の予約票・採血結果のテンプレートを入れる
function seedTemplates(dir) {
  const db = openDb(dir);
  db.prepare("INSERT INTO providers (name, kind) VALUES ('テスト病院', '病院')").run();
  db.prepare("INSERT INTO lab_items (name, unit) VALUES ('AST', 'U/L')").run();
  const ins = db.prepare(
    'INSERT INTO templates (provider_id, paper_kind, fields) VALUES (1, ?, ?)',
  );
  ins.run(
    '予約票',
    JSON.stringify([
      { name: '予約日', column: 'appointment_date' },
      { name: '診療科', column: 'department' },
      { name: '料金', column: 'fee' },
    ]),
  );
  ins.run('採血結果', JSON.stringify([{ name: 'AST', column: 'lab_item', labItemId: 1 }]));
  db.close();
}

const count = (dir, table) => {
  const db = openDb(dir);
  const n = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
  db.close();
  return n;
};

const apptForm = {
  kind: '予約票',
  providerName: 'テスト病院',
  providerKind: '病院',
  date: '2026-12-03',
  a_date: ['2027-03-01', ''],
  a_time: ['10:00', ''],
  a_dept: ['内科', ''],
  a_note: ['診察', ''],
  fee: '1500',
};

test('parseReviewForm：採血の数値は採血結果の紙のときだけ受け取る', () => {
  const form = new URLSearchParams({
    kind: '処方箋',
    date: '2026-01-01',
    i_name: 'AST',
    i_value: '1',
  });
  const r = parseReviewForm(form, { kind: '採血結果', provider: { kind: '病院' } });
  assert.equal(r.kind, '処方箋');
  assert.deepEqual(r.items, []);
  const lab = parseReviewForm(
    new URLSearchParams({ kind: '採血結果', i_name: 'AST', i_value: '1', i_judge: '変' }),
    { kind: '採血結果', provider: { kind: '病院' } },
  );
  assert.equal(lab.items[0].judgement, 'なし');
});

test('回転：読み取った角度で表示し、回転と保存で記録に残り、保存後の画像も同じ向き', async () => {
  const rotated = { ...apptRead, rotate: 180 };
  await withApp(
    { readImage: async () => rotated },
    async ({ get, request, postForm, upload, dataDir }) => {
      seedTemplates(dataDir);
      const a = JSON.parse((await upload(PNG, 'a.png')).text);
      const page = await get(`/uploads/${a.id}`);
      assert.match(page.text, /data-rotate="180"/);
      assert.match(page.text, />回転</);
      // 回転のボタンが送る角度を記録する
      const r = await request('POST', `/pending/${a.id}/rotate?deg=270`);
      assert.equal(JSON.parse(r.text).rotate, 270);
      assert.match((await get(`/uploads/${a.id}`)).text, /data-rotate="270"/);
      assert.equal((await request('POST', `/pending/${a.id}/rotate?deg=5`)).status, 200);
      await request('POST', `/pending/${a.id}/rotate?deg=90`);
      await postForm(`/uploads/${a.id}/save`, apptForm);
      const db = openDb(dataDir);
      assert.equal(db.prepare('SELECT rotate FROM images').get().rotate, 90);
      db.close();
      // 保存後：同じ向きで表示、元のファイルは変わらない
      assert.match((await get('/photos/1')).text, /data-rotate="90"/);
      assert.equal((await get('/photos/1/file')).buf.equals(PNG), true);
      await request('POST', '/photos/1/rotate?deg=180');
      assert.match((await get('/photos/1')).text, /data-rotate="180"/);
      assert.equal((await request('POST', '/photos/99/rotate?deg=90')).status, 404);
    },
  );
});

test('画像アップロード：何枚も読み取り、確認して保存すると予約・料金が入る', async () => {
  await withApp(
    { readImage: sequence([apptRead, apptRead, { ok: false, error: '時間切れです' }]) },
    async ({ get, postForm, upload, dataDir }) => {
      seedTemplates(dataDir);
      const a = JSON.parse((await upload(PNG, 'a.png')).text);
      const dupe = JSON.parse((await upload(PNG, 'b.png')).text);
      const failed = JSON.parse((await upload(PNG, 'c.png')).text);
      assert.equal(failed.ok, false);

      // 一覧：確認待ちの 3 枚
      const list = await get('/uploads');
      assert.match(list.text, /a\.png/);
      assert.match(list.text, /b\.png/);
      assert.match(list.text, /時間切れです/);

      // 確認の画面：元の画像と読み取り結果が並ぶ
      const page = await get(`/uploads/${a.id}`);
      assert.match(page.text, new RegExp(`/pending/${a.id}/photo`));
      assert.match(page.text, /value="2027-03-01"/);
      assert.match(page.text, /value="1500"/);
      assert.doesNotMatch(page.text, /登録のない紙/);
      assert.doesNotMatch(page.text, /二重登録/);
      assert.equal((await get(`/pending/${a.id}/photo`)).buf.equals(PNG), true);

      // 日付が空なら保存できない
      const noDate = await postForm(`/uploads/${a.id}/save`, { ...apptForm, date: '' });
      assert.equal(noDate.status, 400);
      assert.equal(count(dataDir, 'images'), 0);

      // 保存：次の確認待ちへ進む
      const saved = await postForm(`/uploads/${a.id}/save`, apptForm);
      assert.equal(saved.location, `/uploads/${dupe.id}?added=1&dup=0`);
      assert.equal(count(dataDir, 'images'), 1);
      assert.equal(count(dataDir, 'appointments'), 1);
      assert.equal(count(dataDir, 'fees'), 1);
      assert.equal(count(dataDir, 'visits'), 1);
      const photo = await get('/photos/1/file');
      assert.equal(photo.buf.equals(PNG), true);
      assert.equal((await get(`/pending/${a.id}/photo`)).status, 404);

      // 同じテンプレート・同じ日付：二重登録を知らせ、確認なしでは保存しない
      const dupPage = await get(`/uploads/${dupe.id}`);
      assert.match(dupPage.text, /二重登録/);
      const blocked = await postForm(`/uploads/${dupe.id}/save`, apptForm);
      assert.equal(blocked.status, 409);
      assert.equal(count(dataDir, 'images'), 1);
      const forced = await postForm(`/uploads/${dupe.id}/save`, { ...apptForm, force: '1' });
      assert.equal(forced.status, 303);
      assert.equal(count(dataDir, 'images'), 2);
      // 同じ予約は足さない（件数は 1 のまま）。知らせに件数が付く
      assert.equal(count(dataDir, 'appointments'), 1);
      assert.match(forced.location, /added=0&dup=1$/);
      assert.match((await get(forced.location)).text, /足さなかった 1 件/);
      assert.equal(count(dataDir, 'visits'), 1); // 同じ日付は 1 回の通院にまとまる

      // 失敗した 1 枚は削除できる
      const del = await postForm(`/uploads/${failed.id}/delete`);
      assert.equal(del.location, '/uploads');
      assert.equal((await get(`/uploads/${failed.id}`)).status, 404);
    },
  );
});

test('画像アップロード：日付が読めなければ手入力。入れた日付で保存できる', async () => {
  await withApp(
    { readImage: async () => ({ ...apptRead, date: null }) },
    async ({ get, postForm, upload, dataDir }) => {
      seedTemplates(dataDir);
      const a = JSON.parse((await upload(PNG)).text);
      const page = await get(`/uploads/${a.id}`);
      assert.match(page.text, /日付が読み取れませんでした/);
      const r = await postForm(`/uploads/${a.id}/save`, { ...apptForm, date: '2026-11-05' });
      assert.equal(r.location, '/uploads?saved=1&added=1&dup=0');
      const db = openDb(dataDir);
      assert.equal(db.prepare('SELECT paper_date FROM images').get().paper_date, '2026-11-05');
      assert.equal(findDuplicate(db, 1, '2026-11-05') !== null, true);
      assert.equal(findDuplicate(db, 1, '2026-11-06'), null);
      db.close();
      assert.match((await get('/uploads?saved=1')).text, /保存しました/);
    },
  );
});

test('画像アップロード：登録のない紙は、その場でテンプレート登録へ進み、終わると読み取りに戻る', async () => {
  const receipt = base({
    kind: '領収書',
    date: '2026-12-05',
    provider: { name: 'テスト薬局', kind: '薬局' },
    fee: 640,
  });
  await withApp({ readImage: async () => receipt }, async ({ get, postForm, upload, dataDir }) => {
    const a = JSON.parse((await upload(PNG)).text);
    const page = await get(`/uploads/${a.id}`);
    assert.match(page.text, /登録のない紙です/);
    assert.match(page.text, new RegExp(`href="/templates/new/${a.id}"`));

    // 保存を押しても、登録のない紙は保存せずに案内へ戻る
    const tryNow = await postForm(`/uploads/${a.id}/save`, {
      kind: '領収書',
      providerName: 'テスト薬局',
      providerKind: '薬局',
      date: '2026-12-05',
      fee: '640',
    });
    assert.equal(tryNow.status, 409);
    assert.match(tryNow.text, /テンプレートが未登録です。テンプレート登録を先に行ってください/);
    assert.equal(count(dataDir, 'images'), 0);

    // テンプレート登録（料金だけの紙は 3・4 を飛ばす）
    const t = `/templates/new/${a.id}`;
    assert.equal((await get(t)).status, 200);
    await postForm(`${t}/1`, {
      providerName: 'テスト薬局',
      providerKind: '薬局',
      paperKind: '領収書',
    });
    assert.equal((await postForm(`${t}/2`, { f: '0' })).location, `${t}/5`);
    assert.equal((await postForm(`${t}/5`)).location, `/uploads/${a.id}`);

    // 読み取りに戻り、そのまま保存できる
    const back = await get(`/uploads/${a.id}`);
    assert.doesNotMatch(back.text, /登録のない紙/);
    const saved = await postForm(`/uploads/${a.id}/save`, {
      kind: '領収書',
      providerName: 'テスト薬局',
      providerKind: '薬局',
      date: '2026-12-05',
      fee: '640',
    });
    assert.equal(saved.location, '/uploads?saved=1');
    const db = openDb(dataDir);
    const fee = db.prepare('SELECT amount, image_id FROM fees').get();
    db.close();
    assert.equal(fee.amount, 640);
    assert.equal(fee.image_id, 1);
  });
});

test('画像アップロード：採血の数値は採血結果の紙からだけ。選ばなかった項目は残さない', async () => {
  await withApp(
    { readImage: sequence([labRead, base({ kind: '処方箋', date: '2026-12-03', medicines: [] })]) },
    async ({ get, postForm, upload, dataDir }) => {
      seedTemplates(dataDir);
      const db = openDb(dataDir);
      db.prepare(
        "INSERT INTO templates (provider_id, paper_kind, fields) VALUES (1, '処方箋', '[]')",
      ).run();
      db.close();
      const lab = JSON.parse((await upload(PNG)).text);
      const rx = JSON.parse((await upload(PNG)).text);
      const page = await get(`/uploads/${lab.id}`);
      assert.match(page.text, /H・L の印/);
      const form = {
        kind: '採血結果',
        providerName: 'テスト病院',
        providerKind: '病院',
        date: '2026-12-03',
        i_name: ['AST', '選ばなかった項目'],
        i_value: ['45', '1'],
        i_unit: ['U/L', ''],
        i_low: ['10', ''],
        i_high: ['40', ''],
        i_judge: ['高い', 'なし'],
      };
      await postForm(`/uploads/${lab.id}/save`, form);
      const d = openDb(dataDir);
      const rows = d.prepare('SELECT value, judgement, low, high FROM lab_results').all();
      d.close();
      assert.equal(rows.length, 1);
      assert.deepEqual({ ...rows[0] }, { value: '45', judgement: '高い', low: 10, high: 40 });

      // 処方箋に数値を付けて送っても、検査結果は増えない（画像だけ残す）
      await postForm(`/uploads/${rx.id}/save`, {
        ...form,
        kind: '処方箋',
        date: '2026-12-04',
      });
      assert.equal(count(dataDir, 'lab_results'), 1);
      assert.equal(count(dataDir, 'images'), 2);
    },
  );
});
