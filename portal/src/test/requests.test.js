import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitRequests } from '../requests.js';
import { buildArgs } from '../pm.js';

test('依頼の塊を見つけて、塊を除いた文と指示の本文に分ける', () => {
  const r = splitRequests(
    '直し方はこうです。\n\n[依頼]\nviews.js のボタンの文言を変える。npm test を通す。\n[/依頼]',
  );
  assert.equal(r.text, '直し方はこうです。');
  assert.deepEqual(r.requests, ['views.js のボタンの文言を変える。npm test を通す。']);
});

test('塊が無ければそのまま。閉じていない塊・空の塊は依頼にしない', () => {
  assert.deepEqual(splitRequests('ただの返事'), { text: 'ただの返事', requests: [] });
  const open = splitRequests('前置き\n[依頼]\n閉じ忘れ');
  assert.equal(open.requests.length, 0);
  assert.match(open.text, /閉じ忘れ/);
  assert.deepEqual(splitRequests('a\n[依頼]\n  \n[/依頼]\nb').requests, []);
});

test('塊が複数あっても、本文だけを取り出す（最大 3 つ）', () => {
  const block = (n) => `[依頼]\n指示${n}\n[/依頼]`;
  const r = splitRequests(`前\n${block(1)}\n中\n${block(2)}\n${block(3)}\n${block(4)}\n後`);
  assert.deepEqual(r.requests, ['指示1', '指示2', '指示3']);
  assert.ok(!r.text.includes('[依頼]'));
  assert.match(r.text, /前/);
  assert.match(r.text, /後/);
});

test('PM の説明文：コードは直せないと書き、依頼の形を教える（アプリは決まりも足す）', () => {
  const system = (name) => {
    const a = buildArgs({ text: 'こんにちは', name, from: '/', sessionId: null });
    return a[a.indexOf('--append-system-prompt') + 1];
  };
  const portal = system('portal');
  assert.match(portal, /コードを直せません/);
  assert.match(portal, /「直せます」/);
  assert.match(portal, /\[依頼\]\n（指示の本文）\n\[\/依頼\]/);
  const other = system('alpha');
  assert.match(other, /コードを直せません/);
  assert.match(other, /\[依頼\]\n（指示の本文）\n\[\/依頼\]/);
  assert.match(other, /projects\/alpha\/src の中だけ/);
  assert.match(other, /Node の標準機能だけ/);
  assert.match(other, /APP_DATA_DIR/);
  assert.match(other, /ログイン確認.*消さない/);
  assert.match(other, /本物の個人情報/);
  assert.match(other, /20 分までなので.*小さく分けて.*1 つずつ/);
  assert.ok(!portal.includes('APP_DATA_DIR'));
  assert.match(portal, /コードは portal\/src の中だけが対象です/);
  assert.ok(!portal.includes('次の段で作ります'));
});
