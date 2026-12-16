import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_WISH_TEXT,
  addWish,
  applyTaskState,
  buildBatchInstruction,
  loadWishes,
  markMaking,
  pickSaved,
  removeWish,
  splitWishes,
  wishStateFor,
} from '../wishes.js';
import { buildArgs } from '../pm.js';
import { canUseFixer } from '../projects.js';

async function withDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wishes-test-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('要望の保存：足す・読む・消す（消せるのは「ためた」だけ）', () =>
  withDir(async (dir) => {
    assert.deepEqual(await loadWishes(dir, 'alpha'), []);
    const a = await addWish(dir, 'alpha', { text: ' ボタンを大きく ', now: 1000 });
    const b = await addWish(dir, 'alpha', { text: '色を変える', source: 'pm', now: 2000 });
    assert.ok(a.ok && b.ok);
    const list = await loadWishes(dir, 'alpha');
    assert.equal(list.length, 2);
    assert.deepEqual(list[0], {
      id: a.wish.id,
      text: 'ボタンを大きく',
      source: 'direct',
      state: 'saved',
      taskId: null,
      createdAt: 1000,
      doneAt: null,
    });
    assert.equal(list[1].source, 'pm');
    assert.notEqual(a.wish.id, b.wish.id);
    // プロジェクトごとに別
    assert.deepEqual(await loadWishes(dir, 'beta'), []);
    assert.equal(await removeWish(dir, 'alpha', a.wish.id), true);
    assert.equal(await removeWish(dir, 'alpha', a.wish.id), false);
    await markMaking(dir, 'alpha', [b.wish.id], 't1');
    assert.equal(await removeWish(dir, 'alpha', b.wish.id), false);
    assert.equal((await loadWishes(dir, 'alpha')).length, 1);
  }));

test('要望の保存：空と 500 文字を超えるものは足さない。同時に足しても消えない', () =>
  withDir(async (dir) => {
    assert.equal((await addWish(dir, 'alpha', { text: '  ' })).ok, false);
    const long = await addWish(dir, 'alpha', { text: 'あ'.repeat(MAX_WISH_TEXT + 1) });
    assert.equal(long.ok, false);
    assert.match(long.error, /500 文字/);
    assert.equal((await addWish(dir, 'alpha', { text: 'あ'.repeat(MAX_WISH_TEXT) })).ok, true);
    await Promise.all(
      Array.from({ length: 8 }, (_, i) => addWish(dir, 'alpha', { text: `要望${i}` })),
    );
    assert.equal((await loadWishes(dir, 'alpha')).length, 9);
    await assert.rejects(() =>
      loadWishes(dir, '../x').then(() => addWish(dir, '../x', { text: 'a' })),
    );
  }));

test('状態の移り変わり：試作で確認待ち・成功で済・失敗とやめたで「ためた」に戻る', () =>
  withDir(async (dir) => {
    const ids = [];
    for (const text of ['一', '二', '三'])
      ids.push((await addWish(dir, 'alpha', { text })).wish.id);
    const picked = await pickSaved(dir, 'alpha', [ids[0], ids[1], 'nothing']);
    assert.deepEqual(
      picked.map((w) => w.text),
      ['一', '二'],
    );
    await markMaking(dir, 'alpha', [ids[0], ids[1]], 't1');
    const states = async () => (await loadWishes(dir, 'alpha')).map((w) => w.state);
    assert.deepEqual(await states(), ['making', 'making', 'saved']);
    // 作っている間は、もう選べない
    assert.deepEqual(await pickSaved(dir, 'alpha', ids), [(await loadWishes(dir, 'alpha'))[2]]);

    const task = (state, extra = {}) => ({ id: 't1', project: 'alpha', state, ...extra });
    await applyTaskState(dir, task('fixing'));
    assert.deepEqual(await states(), ['making', 'making', 'saved']);
    await applyTaskState(dir, task('trial'));
    assert.deepEqual(await states(), ['waiting', 'waiting', 'saved']);
    await applyTaskState(dir, task('done', { finishedAt: 5000 }));
    const done = await loadWishes(dir, 'alpha');
    assert.deepEqual(
      done.map((w) => w.state),
      ['done', 'done', 'saved'],
    );
    assert.equal(done[0].doneAt, 5000);

    for (const end of ['failed', 'cancelled']) {
      const id = `t-${end}`;
      const w = (await addWish(dir, 'beta', { text: end })).wish;
      await markMaking(dir, 'beta', [w.id], id);
      await applyTaskState(dir, { id, project: 'beta', state: 'trial' });
      await applyTaskState(dir, { id, project: 'beta', state: end, finishedAt: 9 });
      const back = (await loadWishes(dir, 'beta')).find((x) => x.id === w.id);
      assert.equal(back.state, 'saved');
      assert.equal(back.taskId, null);
      assert.equal(back.doneAt, null);
    }
    // 関係のない作業の変化では、何も変わらない
    await applyTaskState(dir, { id: 'other', project: 'alpha', state: 'done' });
    assert.deepEqual(await states(), ['done', 'done', 'saved']);
  }));

test('作業の状態から、要望の状態を決める', () => {
  assert.equal(wishStateFor('preparing'), 'making');
  assert.equal(wishStateFor('checking'), 'making');
  assert.equal(wishStateFor('trial'), 'waiting');
  assert.equal(wishStateFor('releasing'), 'making');
  assert.equal(wishStateFor('done'), 'done');
  assert.equal(wishStateFor('failed'), 'saved');
  assert.equal(wishStateFor('cancelled'), 'saved');
});

test('[要望] の塊を取り出す（最大 3 つ。空・閉じていないものは取らない）', () => {
  const r = splitWishes('こうしましょう。\n\n[要望]\nボタンを大きくする\n[/要望]\n以上です');
  assert.deepEqual(r.wishes, ['ボタンを大きくする']);
  assert.ok(!r.text.includes('[要望]'));
  assert.match(r.text, /こうしましょう。/);
  assert.match(r.text, /以上です/);
  assert.deepEqual(splitWishes('ただの返事'), { text: 'ただの返事', wishes: [] });
  assert.deepEqual(splitWishes('a\n[要望]\n  \n[/要望]').wishes, []);
  assert.equal(splitWishes('前\n[要望]\n閉じ忘れ').wishes.length, 0);
  const block = (n) => `[要望]\n${n}\n[/要望]`;
  assert.deepEqual(splitWishes([1, 2, 3, 4].map(block).join('\n')).wishes, ['1', '2', '3']);
  const long = splitWishes(`[要望]\n${'あ'.repeat(600)}\n[/要望]`);
  assert.equal(long.wishes[0].length, MAX_WISH_TEXT);
  // [依頼] の塊は手を付けない
  assert.match(splitWishes('[依頼]\n直す\n[/依頼]').text, /\[依頼\]/);
});

test('まとめた指示：1 行目は「要望 N 件をまとめて直す」、番号付きで並べる', () => {
  const text = buildBatchInstruction([{ text: 'ボタンを大きく' }, { text: '色を変える' }]);
  assert.equal(text, '要望 2 件をまとめて直す\n\n1. ボタンを大きく\n2. 色を変える');
  assert.equal(buildBatchInstruction([{ text: 'a' }]).split('\n')[0], '要望 1 件をまとめて直す');
});

test('直す担当を使えるか：ポータルと、名前の正しい projects/*', () => {
  assert.equal(canUseFixer('portal'), true);
  assert.equal(canUseFixer('alpha'), true);
  assert.equal(canUseFixer('a b'), false);
  assert.equal(canUseFixer('../x'), false);
  assert.equal(canUseFixer(''), false);
});

test('PM の説明文：[依頼] の塊だけを教え、[要望] は教えない', () => {
  const a = buildArgs({ text: 'こんにちは', name: 'portal', from: '/', sessionId: null });
  const system = a[a.indexOf('--append-system-prompt') + 1];
  assert.match(system, /\[依頼\]\n（指示の本文）\n\[\/依頼\]/);
  assert.ok(!system.includes('[要望]'));
});

test('PM の札から足す要望は 2000 文字まで、直接は 500 文字まで', () =>
  withDir(async (dir) => {
    assert.equal((await addWish(dir, 'alpha', { text: 'あ'.repeat(2000), source: 'pm' })).ok, true);
    assert.equal(
      (await addWish(dir, 'alpha', { text: 'あ'.repeat(2001), source: 'pm' })).ok,
      false,
    );
    assert.equal((await addWish(dir, 'alpha', { text: 'あ'.repeat(501) })).ok, false);
  }));
