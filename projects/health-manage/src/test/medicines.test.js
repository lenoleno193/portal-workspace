import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, DB_FILE } from '../db.js';
import { normalizeResult, normalizeMedicines, buildArgs } from '../reader.js';
import { parseReviewForm } from '../review.js';
import { seed, MEDICINE_LISTS, MEDICINE_SUMMARIES } from '../seed.js';
import {
  latestMedicineList,
  rereadMedicineImage,
  listMedicineImages,
  mergeMedicineText,
} from '../medicines.js';
import { fillBlankMedicines, readMedicineFields, buildFieldsArgs } from '../reader.js';
import { rereadAll } from '../reread-medicines.js';
import { withApp, PNG } from './helper.js';

const med = (name, extra = {}) => ({
  name,
  dose: '1 錠',
  usage: '1 日 1 回 夕食後',
  days: '28 日分',
  effect: '作り物の効き目',
  caution: '作り物の注意事項',
  ...extra,
});

const listRead = (medicines, extra = {}) => ({
  ok: true,
  kind: 'お薬リスト',
  date: '2026-12-03',
  provider: { name: 'テスト薬局', kind: '薬局' },
  prescriber: 'テスト病院 内科',
  rotate: 0,
  medicines,
  ...extra,
});

test('normalizeResult：お薬リストは薬ごとに読み、処方元も持つ。2 ページの重なりは 1 つにする', () => {
  const r = normalizeResult({
    kind: 'お薬リスト',
    date: '2026-12-03',
    provider: { name: 'テスト薬局', kind: '薬局' },
    prescriber: ' テスト病院 内科 ',
    medicines: [
      med('A 錠'),
      med('B 錠', { effect: '', caution: undefined }),
      med('A 錠'),
      { name: '' },
      null,
    ],
  });
  assert.equal(r.prescriber, 'テスト病院 内科');
  assert.deepEqual(
    r.medicines.map((m) => m.name),
    ['A 錠', 'B 錠'],
  );
  assert.equal(r.medicines[1].effect, '');
  assert.equal(r.medicines[0].usage, '1 日 1 回 夕食後');
  assert.equal(r.medicines[0].caution, '作り物の注意事項');
  assert.equal(r.medicines[1].caution, '');
});

test('normalizeMedicines：量や飲み方が違えば別の薬。配列でなければ空', () => {
  assert.equal(normalizeMedicines([med('A'), med('A', { usage: '1 日 2 回 朝夕食後' })]).length, 2);
  assert.deepEqual(normalizeMedicines(undefined), []);
});

test('normalizeResult：処方箋は薬を名前だけ控える（オブジェクトでも文字列にする）', () => {
  const r = normalizeResult({ kind: '処方箋', medicines: ['X', { name: 'Y' }] });
  assert.deepEqual(r.medicines, ['X', 'Y']);
});

test('buildArgs：お薬リストの読み方（全ページ・効き目は紙のとおり）の指示が入っている', () => {
  const args = buildArgs({ imagePath: '/data/x.jpg' });
  const sys = args[args.indexOf('--append-system-prompt') + 1];
  assert.ok(sys.includes('2 ページ'));
  assert.ok(sys.includes('作り足さない'));
  assert.ok(sys.includes('caution'));
  assert.ok(sys.includes('処方箋と保険調剤明細書は薬の中身を読まない'));
});

test('parseReviewForm：お薬リストの薬と処方元を読む。ほかの紙では薬を持たない', () => {
  const form = new URLSearchParams();
  form.append('kind', 'お薬リスト');
  form.append('date', '2026-12-03');
  form.append('prescriber', 'テスト病院');
  for (const [k, v] of [
    ['m_name', 'A 錠'],
    ['m_dose', '1 錠'],
    ['m_usage', '朝'],
    ['m_days', '7 日分'],
    ['m_effect', '効く'],
    ['m_caution', '眠くなる'],
    ['m_name', ''],
    ['m_dose', ''],
    ['m_usage', ''],
    ['m_days', ''],
    ['m_effect', ''],
    ['m_caution', ''],
  ]) {
    form.append(k, v);
  }
  const r = parseReviewForm(form, { kind: 'お薬リスト' });
  assert.equal(r.medicines.length, 1);
  assert.equal(r.medicines[0].effect, '効く');
  assert.equal(r.medicines[0].caution, '眠くなる');
  assert.equal(r.prescriber, 'テスト病院');
  form.set('kind', '処方箋');
  assert.deepEqual(parseReviewForm(form, { kind: '処方箋' }).medicines, []);
});

test('seed：薬のサンプルが入り、画面「薬」に一番新しいお薬リストが出る', async () => {
  await withApp({}, async ({ get, dataDir }) => {
    assert.equal(seed(dataDir), true);
    const db = openDb(dataDir);
    const latest = latestMedicineList(db);
    db.close();
    const newest = MEDICINE_LISTS.at(-1);
    assert.equal(latest.date, newest.date);
    assert.equal(latest.items.length, newest.medicines.length);
    assert.ok(latest.image_id);
    const page = await get('/medicines');
    assert.equal(page.status, 200);
    assert.match(page.text, /aria-current="page">薬</);
    for (const m of newest.medicines) assert.ok(page.text.includes(m.name));
    assert.ok(page.text.includes(newest.medicines[0].effect));
    for (const m of newest.medicines) assert.ok(page.text.includes(m.caution));
    assert.equal(
      (page.text.match(/<details class="card med">/g) ?? []).length,
      newest.medicines.length,
    );
    assert.ok(page.text.includes('サンプル薬局'));
    assert.ok(page.text.includes(newest.prescriber));
    assert.match(page.text, new RegExp(`href="/photos/${latest.image_id}"`));
    assert.equal((await get('/medicines', { login: false })).status, 302);
  });
});

test('画面「薬」：薬がなければ空の案内', async () => {
  await withApp({}, async ({ get }) => {
    assert.match((await get('/medicines')).text, /まだ薬がありません/);
  });
});

test('画像アップロード：お薬リストを見比べて直して保存すると、薬・通院・元の画像につながる', async () => {
  const read = listRead([med('A 錠'), med('B 錠', { effect: '' })]);
  await withApp({ readImage: async () => read }, async ({ get, postForm, upload, dataDir }) => {
    const db0 = openDb(dataDir);
    db0.prepare("INSERT INTO providers (name, kind) VALUES ('テスト薬局', '薬局')").run();
    db0
      .prepare(
        "INSERT INTO templates (provider_id, paper_kind, fields) VALUES (1, 'お薬リスト', '[]')",
      )
      .run();
    db0.close();
    const up = JSON.parse((await upload(PNG)).text);
    const page = await get(`/uploads/${up.id}`);
    assert.match(page.text, /name="m_name" value="A 錠"/);
    assert.match(page.text, /name="prescriber" value="テスト病院 内科"/);
    const res = await postForm(`/uploads/${up.id}/save`, {
      kind: 'お薬リスト',
      providerName: 'テスト薬局',
      providerKind: '薬局',
      date: '2026-12-03',
      prescriber: 'テスト病院 内科',
      m_name: ['A 錠', 'C 錠'],
      m_dose: ['2 錠', '1 錠'],
      m_usage: ['1 日 2 回', '就寝前'],
      m_days: ['14 日分', '14 日分'],
      m_effect: ['直した効き目', ''],
      m_caution: ['直した注意事項', ''],
    });
    assert.equal(res.location, '/uploads?saved=1');
    const db = openDb(dataDir);
    const rows = db
      .prepare('SELECT name, dose, effect, caution, image_id, visit_id FROM medicines')
      .all();
    const visit = db.prepare('SELECT id FROM visits WHERE date = ?').get('2026-12-03');
    db.close();
    assert.deepEqual(
      rows.map((r) => [r.name, r.dose, r.effect, r.caution]),
      [
        ['A 錠', '2 錠', '直した効き目', '直した注意事項'],
        ['C 錠', '1 錠', '', ''],
      ],
    );
    assert.equal(rows[0].image_id, 1);
    assert.equal(rows[0].visit_id, visit.id);
  });
});

test('処方箋は薬を保存しない', async () => {
  await withApp(
    { readImage: async () => ({ ...listRead([]), kind: '処方箋', medicines: ['X'] }) },
    async ({ postForm, upload, dataDir }) => {
      const db0 = openDb(dataDir);
      db0.prepare("INSERT INTO providers (name, kind) VALUES ('テスト薬局', '薬局')").run();
      db0
        .prepare(
          "INSERT INTO templates (provider_id, paper_kind, fields) VALUES (1, '処方箋', '[]')",
        )
        .run();
      db0.close();
      const up = JSON.parse((await upload(PNG)).text);
      await postForm(`/uploads/${up.id}/save`, {
        kind: '処方箋',
        providerName: 'テスト薬局',
        providerKind: '薬局',
        date: '2026-12-03',
        m_name: ['A 錠'],
      });
      const db = openDb(dataDir);
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM medicines').get().c, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM images').get().c, 1);
      db.close();
    },
  );
});

test('再読み取り：保存したお薬リストの画像から薬を入れ直す。失敗したら今の薬は変えない', async () => {
  let next = listRead([med('新 A 錠'), med('新 B 錠')]);
  await withApp({ readImage: async () => next }, async ({ get, postForm, dataDir }) => {
    seed(dataDir);
    const db = openDb(dataDir);
    const images = listMedicineImages(db);
    db.close();
    assert.equal(images.length, MEDICINE_LISTS.length);
    const target = images[0]; // いちばん新しい
    assert.equal(target.count, MEDICINE_LISTS.at(-1).medicines.length);

    const ok = await postForm(`/medicines/reread/${target.id}`);
    assert.equal(ok.location, '/medicines?reread=2&empty=0');
    const page = await get('/medicines?reread=2');
    assert.match(page.text, /再読み取りしました/);
    assert.ok(page.text.includes('新 A 錠'));

    next = { ok: false, error: '時間切れです' };
    const ng = await postForm(`/medicines/reread/${target.id}`);
    assert.match(decodeURIComponent(ng.location), /時間切れです/);
    const d = openDb(dataDir);
    assert.equal(latestMedicineList(d).items.length, 2);
    d.close();

    next = { ...listRead([med('X')]), kind: '予約票' };
    assert.equal(
      (await postForm(`/medicines/reread/${target.id}`)).location.includes('error'),
      true,
    );
    assert.equal((await postForm('/medicines/reread/999')).location.includes('error'), true);
  });
});

test('再読み取り（コマンド）：薬のない保存済みお薬リストにも薬が入る', async () => {
  await withApp({}, async ({ dataDir }) => {
    seed(dataDir);
    const db = openDb(dataDir);
    db.prepare('DELETE FROM medicines').run();
    const imageId = listMedicineImages(db)[0].id;
    const r = await rereadMedicineImage(db, dataDir, imageId, async () => listRead([med('A 錠')]));
    assert.deepEqual(r, { ok: true, count: 1, empty: 0 });
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM medicines').get().c, 1);
    assert.equal(db.prepare('SELECT caution FROM medicines').get().caution, '作り物の注意事項');
    db.close();
    const lines = await rereadAll(dataDir, [], async () => listRead([med('A 錠'), med('B 錠')]));
    assert.equal(lines.length, MEDICINE_LISTS.length);
    assert.ok(lines.every((l) => l.includes('薬 2 件')));
  });
});

const full = (name, extra = {}) =>
  med(name, {
    effect: `${name}の効き目の全文`,
    effect_summary: `${name}の効き目の要約`,
    caution: `${name}の注意事項の全文`,
    caution_summary: `${name}の注意事項の要約`,
    ...extra,
  });

test('mergeMedicineText：空で上書きしない・新しい文は採用・手で直した欄は守る', () => {
  const old = { ...full('A'), effect_edited: 0, caution_edited: 1, caution: '手で直した文' };
  const empty = { ...med('A'), effect: '', caution: '', effect_summary: '', caution_summary: '' };
  const kept = mergeMedicineText(empty, old);
  assert.equal(kept.effect, 'Aの効き目の全文');
  assert.equal(kept.effect_summary, 'Aの効き目の要約');
  assert.equal(kept.caution, '手で直した文');
  assert.equal(kept.caution_edited, 1);
  const renewed = mergeMedicineText(
    { ...empty, effect: '新しい全文', effect_summary: '新しい要約', caution: '読み直した文' },
    old,
  );
  assert.equal(renewed.effect, '新しい全文');
  assert.equal(renewed.effect_summary, '新しい要約');
  assert.equal(renewed.caution, '手で直した文'); // 手で直した欄は新しい文でも上書きしない
  // 全文が新しくなって要約が空のときは、古い要約を残さない
  const stale = mergeMedicineText({ ...empty, effect: '別の全文' }, old);
  assert.equal(stale.effect, '別の全文');
  assert.equal(stale.effect_summary, '');
  assert.equal(mergeMedicineText(empty, undefined), empty);
});

test('再読み取り：続けて読んでも前の文が消えない（名前の空白の違いは同じ薬）', async () => {
  await withApp({}, async ({ dataDir }) => {
    seed(dataDir);
    const db = openDb(dataDir);
    const id = listMedicineImages(db)[0].id;
    const read = (list) => async () => listRead(list);
    const r1 = await rereadMedicineImage(db, dataDir, id, read([full('A 錠'), full('B 錠')]));
    assert.deepEqual(r1, { ok: true, count: 2, empty: 0 });
    const blank = { effect: '', caution: '', effect_summary: '', caution_summary: '' };
    const r2 = await rereadMedicineImage(
      db,
      dataDir,
      id,
      read([full('A錠', blank), full('B 錠', { caution: '', caution_summary: '' })]),
    );
    assert.deepEqual(r2, { ok: true, count: 2, empty: 0 });
    const rows = db
      .prepare('SELECT name, effect, caution, caution_summary FROM medicines WHERE image_id = ?')
      .all(id);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].effect, 'A 錠の効き目の全文');
    assert.equal(rows[0].caution, 'A 錠の注意事項の全文');
    assert.equal(rows[1].caution, 'B 錠の注意事項の全文');
    assert.equal(rows[1].caution_summary, 'B 錠の注意事項の要約');
    // 新しく入った薬の空欄は、空のまま数える
    const r3 = await rereadMedicineImage(db, dataDir, id, read([full('C 錠', blank)]));
    assert.deepEqual(r3, { ok: true, count: 1, empty: 2 });
    db.close();
  });
});

test('fillBlankMedicines：空の薬の欄だけを最大 2 回頼み、読めている文は変えない', async () => {
  const result = {
    medicines: [full('A'), full('B', { caution: '', caution_summary: '' }), full('C')],
  };
  const asked = [];
  await fillBlankMedicines(result, async (names) => {
    asked.push(names);
    return { ok: true, medicines: [] };
  });
  assert.deepEqual(asked, [['B'], ['B']]); // 読めないままでも 2 回まで
  const result2 = {
    medicines: [full('A', { effect_summary: '' }), full('B', { caution: '', caution_summary: '' })],
  };
  const asked2 = [];
  await fillBlankMedicines(result2, async (names) => {
    asked2.push(names);
    return {
      ok: true,
      medicines: [
        { name: 'A', effect: 'Aの効き目の全文', effect_summary: '補った要約', caution: '別の文' },
        { name: 'B', caution: '補った全文', caution_summary: '補った要約', effect: '別の文' },
      ],
    };
  });
  assert.deepEqual(asked2, [['A', 'B']]); // 埋まったら 1 回で終わる
  assert.equal(result2.medicines[0].effect_summary, '補った要約');
  assert.equal(result2.medicines[0].caution, 'Aの注意事項の全文');
  assert.equal(result2.medicines[1].caution, '補った全文');
  assert.equal(result2.medicines[1].effect, 'Bの効き目の全文');
  // 失敗や例外でも止まらない
  const result3 = { medicines: [full('A', { effect: '' })] };
  let calls = 0;
  await fillBlankMedicines(result3, async () => {
    calls++;
    if (calls === 1) throw new Error('x');
    return { ok: true, medicines: [] };
  });
  assert.equal(calls, 1);
});

test('buildFieldsArgs：聞いた薬だけ・全文は紙のとおり・要約は全文にないことを書かない', () => {
  const args = buildFieldsArgs({ imagePath: '/data/x.jpg', names: ['A 錠'] });
  assert.ok(args[1].includes('A 錠'));
  const sys = args[args.indexOf('--append-system-prompt') + 1];
  assert.ok(sys.includes('言い換えたりしない'));
  assert.ok(sys.includes('全文にないことは書かない'));
  assert.equal(typeof readMedicineFields, 'function');
});

test('画面「薬」：要約と全文の切り替え（最初は要約）・編集で全文を直せて再読み取りでも守られる', async () => {
  const sample = MEDICINE_LISTS.at(-1).medicines[0];
  await withApp(
    { readImage: async () => listRead([full(sample.name, { caution: '' })]) },
    async (app) => {
      const { get, postForm, dataDir } = app;
      seed(dataDir);
      const page = await get('/medicines');
      assert.match(page.text, /id="view-sum" checked/);
      assert.doesNotMatch(page.text, /id="view-full" checked/);
      assert.match(
        page.text,
        /<label for="view-sum">要約<\/label><label for="view-full">全文<\/label>/,
      );
      assert.ok(
        page.text.includes(`<p class="sum">${MEDICINE_SUMMARIES[sample.name].effect_summary}</p>`),
      );
      assert.ok(page.text.includes(`<p class="full">${sample.effect}</p>`));
      assert.ok(page.text.includes(`<p class="full">${sample.caution}</p>`));
      assert.match(page.text, /data-busy="読み取り中…"/);
      assert.match(page.text, /<script src="\/busy\.js"/);
      assert.match((await get('/busy.js')).text, /form\[data-busy\]/);

      const db = openDb(dataDir);
      const id = latestMedicineList(db).items[0].id;
      db.close();
      const edit = await get(`/medicines/${id}/edit`);
      assert.match(edit.text, /<button type="submit">保存<\/button>/);
      assert.equal((await get('/medicines/9999/edit')).status, 404);
      const saved = await postForm(`/medicines/${id}`, {
        effect: '手で直した効き目',
        caution: ' ',
      });
      assert.equal(saved.location, '/medicines?saved=1');
      assert.equal((await postForm('/medicines/9999', { effect: 'x' })).status, 404);
      let row = openDb(dataDir);
      const after = row.prepare('SELECT * FROM medicines WHERE id = ?').get(id);
      assert.equal(after.effect, '手で直した効き目');
      assert.equal(after.effect_summary, '');
      assert.equal(after.effect_edited, 1);
      assert.equal(after.caution, '');
      assert.equal(after.caution_edited, 1);
      const imageId = latestMedicineList(row).image_id;
      row.close();
      assert.equal(
        (await postForm(`/medicines/reread/${imageId}`)).location,
        '/medicines?reread=1&empty=1',
      );
      row = openDb(dataDir);
      const kept = row
        .prepare('SELECT effect, caution FROM medicines WHERE image_id = ?')
        .get(imageId);
      row.close();
      assert.equal(kept.effect, '手で直した効き目');
      assert.equal(kept.caution, ''); // 手で空にした欄も、再読み取りで上書きしない
      const done = await get('/medicines?reread=1&empty=1');
      assert.match(done.text, /薬 1 件、空のまま残った欄 1 件/);
    },
  );
});

test('seed：サンプルの薬は要約と全文の両方を持ち、2 回目は二重に入れない', async () => {
  await withApp({}, async ({ dataDir }) => {
    assert.equal(seed(dataDir), true);
    assert.equal(seed(dataDir), false);
    const db = openDb(dataDir);
    const rows = db.prepare('SELECT * FROM medicines').all();
    db.close();
    assert.equal(
      rows.length,
      MEDICINE_LISTS.reduce((n, l) => n + l.medicines.length, 0),
    );
    for (const r of rows) {
      assert.ok(r.effect && r.effect_summary && r.caution && r.caution_summary);
    }
  });
});

test('openDb：要約・手で直した印の列がない以前のデータベースにも列を足す', async () => {
  await withApp({}, async ({ dataDir }) => {
    openDb(dataDir).close();
    const raw = new DatabaseSync(path.join(dataDir, DB_FILE));
    raw.exec('ALTER TABLE medicines DROP COLUMN effect_summary');
    raw.exec('ALTER TABLE medicines DROP COLUMN caution_edited');
    raw.close();
    const db = openDb(dataDir);
    const cols = db
      .prepare('PRAGMA table_info(medicines)')
      .all()
      .map((c) => c.name);
    db.close();
    assert.ok(cols.includes('effect_summary') && cols.includes('caution_edited'));
  });
});

test('openDb：注意事項の列がない以前のデータベースにも列を足す', async () => {
  await withApp({}, async ({ dataDir }) => {
    openDb(dataDir).close();
    const raw = new DatabaseSync(path.join(dataDir, DB_FILE));
    raw.exec('ALTER TABLE medicines DROP COLUMN caution');
    raw.close();
    const db = openDb(dataDir);
    assert.ok(
      db
        .prepare('PRAGMA table_info(medicines)')
        .all()
        .some((c) => c.name === 'caution'),
    );
    db.close();
  });
});
