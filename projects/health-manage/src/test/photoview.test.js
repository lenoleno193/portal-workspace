import { test } from 'node:test';
import assert from 'node:assert/strict';
import { photoViewer, clampPan, PHOTO_JS } from '../photoview.js';
import { UPLOAD_JS, uploadPicker } from '../uploads.js';
import { withApp, COOKIE } from './helper.js';

test('photoViewer：大・小のボタンと、回転の角度（正しい値だけ）を持つ', () => {
  const html = photoViewer('/pending/x/photo', '元の画像', 90);
  assert.match(html, /data-rotate="90"/);
  assert.match(html, />大</);
  assert.match(html, />小</);
  assert.match(photoViewer('/a', '写真', 45), /data-rotate="0"/);
  assert.match(html, />回転</);
  assert.doesNotMatch(html, /data-rotate-url/);
  assert.match(photoViewer('/a', '写真', 0, '/x/rotate'), /data-rotate-url="\/x\/rotate"/);
  // 横向きのときは枠の縦横を入れ替えて、はみ出さない
  assert.match(PHOTO_JS, /turned/);
  assert.match(photoViewer('/a', '<b>', 0), /&#60;b&#62;/);
});

test('clampPan：等倍では動かさず、拡大したぶんだけ動かせる', () => {
  assert.equal(clampPan(50, 1, 400), 0);
  assert.equal(clampPan(50, 2, 400), 50);
  assert.equal(clampPan(9999, 2, 400), 300);
  assert.equal(clampPan(-9999, 2, 400), -300);
});

test('画像選択：ボタンは 1 つだけで、標準のファイル選択は隠す', () => {
  const html = uploadPicker('upload');
  assert.equal(html.match(/<button/g).length, 1);
  assert.match(html, />画像選択</);
  assert.match(html, /<input type="file" accept="image\/\*" multiple hidden/);
  assert.doesNotMatch(html, /アップロード</);
  assert.doesNotMatch(uploadPicker('template'), /multiple/);
  assert.match(UPLOAD_JS, /addEventListener\('change'/);
  assert.match(UPLOAD_JS, /画像ではありません/);
  assert.match(UPLOAD_JS, /大きすぎます/);
  assert.match(PHOTO_JS, /dblclick/);
});

test('画面：確認は写真と数値の見比べ、script は /photo.js・/upload.js で届く', async () => {
  const read = {
    ok: true,
    kind: '予約票',
    date: '2026-12-03',
    provider: { name: 'テスト病院', kind: '病院' },
    appointments: [],
    fee: null,
    qr: { found: false, text: '' },
    seconds: 1,
  };
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
    'base64',
  );
  await withApp({ readImage: async () => read }, async ({ request }) => {
    const list = await request('GET', '/uploads');
    assert.match(list.text, />画像選択</);
    assert.doesNotMatch(list.text, /type="submit">アップロード/);
    const up = await request('POST', '/api/pending?purpose=upload', {
      body: png,
      headers: { 'X-File-Name': 'a.png' },
    });
    const id = JSON.parse(up.text).id;
    const page = await request('GET', `/uploads/${id}`);
    assert.match(page.text, /class="compare"/);
    assert.match(page.text, /class="pv"/);
    assert.match(page.text, /src="\/photo\.js"/);
    const js = await request('GET', '/photo.js');
    assert.equal(js.status, 200);
    assert.match(js.headers['content-security-policy'], /img-src 'self' blob:/);
    const tpl = await request('GET', '/templates');
    assert.match(tpl.text, />画像選択</);
    assert.ok(COOKIE);
  });
});
