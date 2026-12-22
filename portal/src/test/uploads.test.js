import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, mkdir, writeFile, symlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  IMAGE_MAX_EDGE,
  UPLOAD_NAME_RE,
  parseMultipart,
  sniffImage,
  checkImages,
  saveImages,
  resolveUpload,
  withImages,
} from '../uploads.js';
import { buildArgs } from '../pm.js';
import { loadChat } from '../chats.js';
import { pmPage, chatHtml } from '../views.js';
import { makeEnv, startServer, request, login } from './helper.js';

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20, 1)]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(20, 2),
]);
const GIF = Buffer.from('GIF89a------');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);

// multipart の本文を作る。parts：{ name, value } か { name, filename, type, data }
function multipart(parts, boundary = 'XyZ123') {
  const bufs = [];
  for (const p of parts) {
    const disp = `Content-Disposition: form-data; name="${p.name}"${p.filename === undefined ? '' : `; filename="${p.filename}"`}`;
    const type = p.type ? `\r\nContent-Type: ${p.type}` : '';
    bufs.push(Buffer.from(`--${boundary}\r\n${disp}${type}\r\n\r\n`));
    bufs.push(Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.value ?? ''));
    bufs.push(Buffer.from('\r\n'));
  }
  bufs.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(bufs), type: `multipart/form-data; boundary=${boundary}` };
}

const img = (name, data = JPEG, type = 'image/jpeg') => ({
  name: 'images',
  filename: name,
  type,
  data,
});

test('multipart の読み取り：文字・ファイル・中身に改行や区切りに似た文字があっても読める', () => {
  const tricky = Buffer.concat([JPEG, Buffer.from('\r\n--XyZ12\r\n--\r\n')]);
  const { body, type } = multipart([
    { name: 'from', value: '/projects/alpha' },
    { name: 'text', value: '日本語\nの文' },
    img('a.jpg', tricky),
    img('b.png', PNG, 'image/png'),
  ]);
  const r = parseMultipart(body, type);
  assert.equal(r.fields.get('from'), '/projects/alpha');
  assert.equal(r.fields.get('text'), '日本語\nの文');
  assert.equal(r.files.length, 2);
  assert.equal(r.files[0].filename, 'a.jpg');
  assert.equal(r.files[0].type, 'image/jpeg');
  assert.ok(r.files[0].data.equals(tricky));
  assert.ok(r.files[1].data.equals(PNG));
  // 引用符つきの boundary・壊れた本文
  assert.ok(parseMultipart(body, 'multipart/form-data; boundary="XyZ123"'));
  assert.equal(parseMultipart(body, 'multipart/form-data'), null);
  assert.equal(parseMultipart(Buffer.from('--XyZ123\r\nabc'), type), null);
});

test('画像の中身の印：JPEG・PNG・WebP・GIF だけ', () => {
  assert.equal(sniffImage(JPEG), 'jpg');
  assert.equal(sniffImage(PNG), 'png');
  assert.equal(sniffImage(GIF), 'gif');
  assert.equal(sniffImage(WEBP), 'webp');
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(sniffImage(Buffer.from('<html>')), null);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
});

test('画像の確かめ：枚数・大きさ・形式。中身の印が画像でないものは断る', () => {
  const f = (filename, data, type) => ({ field: 'images', filename, type, data });
  const ok = checkImages([f('a.jpg', JPEG, 'image/jpeg'), f('b.PNG', PNG, 'image/png')]);
  assert.equal(ok.ok, true);
  assert.deepEqual(
    ok.images.map((i) => i.ext),
    ['jpg', 'png'],
  );
  // 何も選ばなかったときの空のファイル欄は、無いものとして扱う
  assert.deepEqual(checkImages([f('', Buffer.alloc(0), 'application/octet-stream')]), {
    ok: true,
    images: [],
  });
  const many = Array.from({ length: MAX_IMAGES + 1 }, (_, i) => f(`${i}.jpg`, JPEG, 'image/jpeg'));
  assert.match(checkImages(many).error, /4 枚まで/);
  const big = Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES)]);
  assert.match(checkImages([f('big.jpg', big, 'image/jpeg')]).error, /大きすぎ/);
  const exact = Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES - JPEG.length)]);
  assert.equal(checkImages([f('exact.jpg', exact, 'image/jpeg')]).ok, true);
  // 名前も種類も画像のふりをしていても、中身が画像でなければ断る
  const fakeImg = Buffer.from('<?php echo 1; ?>');
  assert.match(checkImages([f('evil.jpg', fakeImg, 'image/jpeg')]).error, /evil\.jpg は使えません/);
  // 種類や拡張子が画像でないものも断る
  assert.equal(checkImages([f('a.jpg', JPEG, 'text/html')]).ok, false);
  assert.equal(checkImages([f('a.svg', JPEG, 'image/jpeg')]).ok, false);
  assert.equal(checkImages([f('a.html', JPEG, 'image/jpeg')]).ok, false);
});

test('保存：名前はポータルが付ける（日時＋ランダム）。元のファイル名は使わない', async () => {
  const env = await makeEnv();
  try {
    const at = Date.UTC(2026, 11, 17, 8, 30, 5);
    const names = await saveImages(
      env.dataDir,
      'alpha',
      [
        { ext: 'jpg', data: JPEG },
        { ext: 'png', data: PNG },
      ],
      at,
    );
    assert.equal(names.length, 2);
    assert.match(names[0], /^20261217-083005-[0-9a-f]{8}\.jpg$/);
    assert.ok(names.every((n) => UPLOAD_NAME_RE.test(n)));
    assert.notEqual(names[0], names[1]);
    const dir = path.join(env.dataDir, 'uploads', 'alpha');
    assert.deepEqual((await readdir(dir)).sort(), [...names].sort());
    assert.ok((await readFile(path.join(dir, names[0]))).equals(JPEG));
    await assert.rejects(saveImages(env.dataDir, '../x', [{ ext: 'jpg', data: JPEG }]));
  } finally {
    await env.cleanup();
  }
});

test('置き場の読み出し：決まった形の名前だけ。外に出る名前・別の置き場への道は null', async () => {
  const env = await makeEnv();
  try {
    const [name] = await saveImages(env.dataDir, 'alpha', [{ ext: 'jpg', data: JPEG }]);
    const own = await resolveUpload(env.dataDir, 'alpha', name);
    assert.equal(own, path.join(await realpath(env.dataDir), 'uploads', 'alpha', name));
    for (const bad of ['../../auth.json', '..', 'x.jpg', `${name}/..`, '%2e%2e', 'a b.jpg']) {
      assert.equal(await resolveUpload(env.dataDir, 'alpha', bad), null, bad);
    }
    assert.equal(await resolveUpload(env.dataDir, 'beta', name), null);
    assert.equal(await resolveUpload(env.dataDir, '../alpha', name), null);
    // 置き場の外を指すリンクは通さない
    const outside = path.join(env.root, 'outside.jpg');
    await writeFile(outside, JPEG);
    const link = '20260101-000000-deadbeef.jpg';
    await symlink(outside, path.join(env.dataDir, 'uploads', 'alpha', link));
    assert.equal(await resolveUpload(env.dataDir, 'alpha', link), null);
  } finally {
    await env.cleanup();
  }
});

test('PM に渡す文：後ろに「添付の画像：」と絶対の場所が 1 行ずつ付く', () => {
  assert.equal(withImages('こんにちは', []), 'こんにちは');
  const t = withImages('これを見て', ['/data/uploads/alpha/a.jpg', '/data/uploads/alpha/b.png']);
  assert.match(
    t,
    /^これを見て\n\n添付の画像：\n\/data\/uploads\/alpha\/a\.jpg\n\/data\/uploads\/alpha\/b\.png\n/,
  );
  assert.match(t, /画像を.*読んで/);
  assert.match(withImages('', ['/x/a.jpg']), /画像だけ/);
});

test('PM の許可：Read にそのプロジェクトの置き場だけが入る', () => {
  const args = buildArgs({
    text: 'x',
    name: 'alpha',
    from: '',
    repoDir: '/r',
    dataDir: '/home/u/.portal-data',
  });
  const tools = args.slice(args.indexOf('--allowedTools') + 1);
  const reads = tools.filter((x) => x.startsWith('Read('));
  assert.deepEqual(reads, ['Read(//home/u/.portal-data/uploads/alpha/**)']);
  assert.ok(!tools.some((x) => x.includes('uploads/beta')));
});

test('相談の画面：画像のボタン・見本の場所。script は構文エラーにならず、上限は 1 か所の定数', () => {
  const html = pmPage({
    project: { id: 'alpha', title: 'A' },
    chat: { messages: [] },
    status: { running: false, elapsedSec: 0 },
    from: '',
  });
  assert.match(html, /<input type="file" id="img" accept="image\/\*" multiple hidden>/);
  assert.match(html, /id="imgb"[^>]*hidden>画像</);
  assert.match(html, /id="picks"/);
  // 音声のボタン：画像の下に縦 2 段。最初は hidden（JS が出す）
  assert.match(html, /id="voiceb"[^>]*hidden>音声</);
  assert.match(
    html,
    /<div class="btncol"><button[^>]*id="imgb"[^>]*>画像<\/button>\s*<button[^>]*id="voiceb"[^>]*>音声<\/button><\/div>/,
  );
  assert.equal(IMAGE_MAX_EDGE, 1568);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length > 0);
  for (const code of scripts) assert.doesNotThrow(() => new vm.Script(code));
  const code = scripts.find((c) => c.includes('MAX_EDGE'));
  assert.match(code, /var MAX_EDGE = 1568;/);
  assert.match(code, /var MAX_IMAGES = 4;/);
  assert.ok(!code.includes('__'));
  // 小さい画像は引き伸ばさない（倍率は 1 まで）
  assert.match(code, /Math\.min\(1, MAX_EDGE \/ longSide\)/);
  assert.match(code, /longSide <= MAX_EDGE && file\.size <= 1048576/);
  // 1 枚ずつ結果を受け取り、開けない画像は元のまま送る・外す。選んだ時点で HEIC を知らせる。逆斜線は使わない
  assert.match(code, /function shrinkOne\(file\)/);
  assert.ok(!code.includes('Promise.allSettled('));
  assert.match(code, /この形式は送れないかもしれません/);
  assert.match(code, /は開けない形式（/);
  assert.match(code, /'画像 ' \+ sent \+ ' 枚を送りました'/);
  assert.ok(!code.includes(String.fromCharCode(92)), 'script に逆斜線があります');
});

test('縮めずに元のまま送られる JPEG・PNG は受け付け、HEIC の印の画像は断る', () => {
  const f = (filename, data, type) => ({ field: 'images', filename, type, data });
  // 開けなかったときの元のファイル（名前は image-N.jpg / .png、大きさは 5MB まで）
  const rawJpeg = Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES - JPEG.length)]);
  const rawPng = Buffer.concat([PNG, Buffer.alloc(300000)]);
  const ok = checkImages([
    f('image-1.jpg', rawJpeg, 'image/jpeg'),
    f('image-2.png', rawPng, 'image/png'),
  ]);
  assert.equal(ok.ok, true);
  assert.deepEqual(
    ok.images.map((i) => i.ext),
    ['jpg', 'png'],
  );
  const heic = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from('ftypheic'),
    Buffer.alloc(32),
  ]);
  assert.match(
    checkImages([f('IMG_1.HEIC', heic, 'image/heic')]).error,
    /IMG_1\.HEIC は使えません/,
  );
  assert.equal(checkImages([f('image-1.jpg', heic, 'image/jpeg')]).ok, false); // 印が画像でない
});

test('会話の表示：自分の発言の下に見本が並び、2 秒ごとの描き直しの HTML にも入る', () => {
  const messages = [
    {
      role: 'you',
      text: 'これ',
      images: ['20261217-083005-0a1b2c3d.jpg', '../../etc/passwd', '<x>'],
    },
    { role: 'pm', text: 'はい', images: ['20261217-083005-0a1b2c3d.jpg'] },
  ];
  const html = chatHtml(messages, { base: '/projects/alpha/pm', from: '', project: 'alpha' });
  assert.equal(html.match(/<img /g).length, 1);
  assert.match(
    html,
    /<a href="\/projects\/alpha\/uploads\/20261217-083005-0a1b2c3d\.jpg" target="_blank" rel="noopener"><img src="\/projects\/alpha\/uploads\/20261217-083005-0a1b2c3d\.jpg"/,
  );
  assert.ok(!html.includes('passwd'));
});

async function withServer(fn) {
  const env = await makeEnv();
  const g = (...a) => execFileSync('git', a, { cwd: env.repoDir });
  g('init', '-q');
  g('config', 'user.name', 't');
  g('config', 'user.email', 't@example.com');
  g('add', '-A');
  g('commit', '-q', '-m', 'x');
  const log = path.join(env.root, 'calls.log');
  const srv = await startServer({
    repoDir: env.repoDir,
    dataDir: env.dataDir,
    claudeBin: fake,
    push: false,
    pmEnv: { ...process.env, FAKE_MODE: 'ok', FAKE_LOG: log },
  });
  const cookie = await login(srv.port);
  const send = (id, parts, { origin = `http://127.0.0.1:${srv.port}`, auth = true } = {}) => {
    const { body, type } = multipart(parts);
    return request(srv.port, {
      method: 'POST',
      path: `/projects/${id}/pm`,
      headers: {
        ...(auth ? { Cookie: cookie } : {}),
        Origin: origin,
        'Content-Type': type,
        'Content-Length': body.length,
      },
      body,
    });
  };
  const calls = async () =>
    (await readFile(log, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  const waitIdle = async () => {
    for (let i = 0; i < 100; i++) {
      const r = await request(srv.port, {
        path: '/projects/alpha/pm/status',
        headers: { Cookie: cookie },
      });
      if (!JSON.parse(r.text).running) return;
      await new Promise((r2) => setTimeout(r2, 50));
    }
  };
  try {
    await fn({ srv, env, cookie, send, calls, waitIdle });
  } finally {
    await srv.close();
    await env.cleanup();
  }
}

test('画像つきの送信：保存し、会話に名前を残し、PM に場所つきの文と置き場の許可を渡す', () =>
  withServer(async ({ srv, env, cookie, send, calls, waitIdle }) => {
    const res = await send('alpha', [
      { name: 'from', value: '/projects/alpha' },
      { name: 'text', value: 'この画面を見て' },
      img('IMG_1.jpg'),
      img('shot.png', PNG, 'image/png'),
    ]);
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.text), { ok: true });
    await waitIdle();
    const chat = await loadChat(env.dataDir, 'alpha');
    const mine = chat.messages[0];
    assert.equal(mine.role, 'you');
    assert.equal(mine.text, 'この画面を見て');
    assert.equal(mine.images.length, 2);
    assert.ok(mine.images.every((n) => UPLOAD_NAME_RE.test(n) && !n.includes('IMG_1')));
    const dir = path.join(env.dataDir, 'uploads', 'alpha');
    assert.deepEqual((await readdir(dir)).sort(), [...mine.images].sort());
    const [call] = await calls();
    const prompt = call[call.indexOf('-p') + 1];
    assert.match(prompt, /^この画面を見て\n\n添付の画像：\n/);
    for (const n of mine.images)
      assert.ok(
        prompt.includes(`${path.join(dir, n)}\n`) || prompt.includes(`${path.join(dir, n)}`),
      );
    const reads = call.filter((x) => x.startsWith('Read('));
    assert.equal(reads.length, 1);
    assert.match(reads[0], /^Read\(\/\/.*\/uploads\/alpha\/\*\*\)$/);
    // 見せる窓口：ログイン済みなら画像、そうでなければログイン画面
    const got = await request(srv.port, {
      path: `/projects/alpha/uploads/${mine.images[0]}`,
      headers: { Cookie: cookie },
    });
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'image/jpeg');
    // 会話の状態にも見本が入る
    const st = await request(srv.port, {
      path: '/projects/alpha/pm/status',
      headers: { Cookie: cookie },
    });
    assert.ok(JSON.parse(st.text).chatHtml.includes(`/projects/alpha/uploads/${mine.images[0]}`));
  }));

test('画像だけ（文字なし）でも送れる。何も無ければ何もしない', () =>
  withServer(async ({ env, send, waitIdle, calls }) => {
    const none = await send('alpha', [{ name: 'text', value: '  ' }]);
    assert.deepEqual(JSON.parse(none.text), { ok: true });
    assert.equal((await loadChat(env.dataDir, 'alpha')).messages.length, 0);
    const res = await send('alpha', [{ name: 'text', value: '' }, img('a.jpg')]);
    assert.equal(res.status, 200);
    await waitIdle();
    const [call] = await calls();
    assert.match(call[call.indexOf('-p') + 1], /画像だけ/);
  }));

test('送信の確かめ：5 枚・大きすぎ・画像でない中身は断り、理由を返して何も保存しない', () =>
  withServer(async ({ env, send, calls }) => {
    const five = Array.from({ length: 5 }, (_, i) => img(`${i}.jpg`));
    const r1 = await send('alpha', [{ name: 'text', value: '書いた文字' }, ...five]);
    assert.equal(r1.status, 400);
    assert.match(JSON.parse(r1.text).error, /4 枚まで/);
    const big = Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES)]);
    const r2 = await send('alpha', [{ name: 'text', value: 'x' }, img('big.jpg', big)]);
    assert.equal(r2.status, 400);
    assert.match(JSON.parse(r2.text).error, /大きすぎ/);
    const r3 = await send('alpha', [
      { name: 'text', value: 'x' },
      img('a.jpg', Buffer.from('<html>ふり</html>')),
    ]);
    assert.equal(r3.status, 400);
    assert.match(JSON.parse(r3.text).error, /a\.jpg は使えません/);
    const r4 = await send('alpha', [{ name: 'text', value: 'x'.repeat(4001) }, img('a.jpg')]);
    assert.equal(r4.status, 400);
    assert.equal((await loadChat(env.dataDir, 'alpha')).messages.length, 0);
    assert.equal(
      await readdir(path.join(env.dataDir, 'uploads'))
        .catch(() => [])
        .then((l) => l.length),
      0,
    );
    assert.equal((await calls()).length, 0);
  }));

test('画像つきの送信も、ログイン・同じ出どころの確かめを通る', () =>
  withServer(async ({ send }) => {
    const anon = await send('alpha', [img('a.jpg')], { auth: false });
    assert.equal(anon.status, 302);
    assert.equal(anon.headers.location, '/login');
    const other = await send('alpha', [img('a.jpg')], { origin: 'http://evil.example' });
    assert.equal(other.status, 403);
  }));

test('画像を見せる窓口：ログインなし・外に出る名前・別の置き場・形の違う名前は断る', () =>
  withServer(async ({ srv, env, cookie }) => {
    const [name] = await saveImages(env.dataDir, 'alpha', [{ ext: 'png', data: PNG }]);
    await mkdir(path.join(env.dataDir, 'uploads', 'beta'), { recursive: true });
    const get = (p, auth = true) =>
      request(srv.port, { path: p, headers: auth ? { Cookie: cookie } : {} });
    const anon = await get(`/projects/alpha/uploads/${name}`, false);
    assert.equal(anon.status, 302);
    assert.equal(anon.headers.location, '/login');
    const ok = await get(`/projects/alpha/uploads/${name}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['content-type'], 'image/png');
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    for (const bad of [
      '../../../auth.json',
      '..%2f..%2fauth.json',
      '%2e%2e%2fsecret.png',
      'a.jpg',
      `${name}%00.png`,
      `..%5c${name}`,
    ]) {
      const r = await get(`/projects/alpha/uploads/${bad}`);
      assert.equal(r.status, 404, bad);
    }
    assert.equal((await get(`/projects/beta/uploads/${name}`)).status, 404);
    assert.equal((await get(`/projects/..%2falpha/uploads/${name}`)).status, 404);
  }));
