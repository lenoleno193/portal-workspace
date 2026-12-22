// 画面のテスト用の道具：偽のポータル・一時のデータ置き場・偽の読み取りで、アプリを立てる
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../app.js';

export const COOKIE = 'portal_sid_8800';

const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = (server) => new Promise((resolve) => server.close(resolve));

// 1×1 の PNG（作り物の画像）
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

// options: { readImage, describeItems, now }
export async function withApp(options, fn) {
  const portal = http.createServer((req, res) => {
    res.writeHead(req.headers.cookie === `${COOKIE}=good` ? 204 : 401);
    res.end();
  });
  const portalPort = await listen(portal);
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'health-app-'));
  const app = createAppServer({
    title: 'テスト',
    dataDir,
    portalUrl: `http://127.0.0.1:${portalPort}`,
    portalPort,
    cookieName: COOKIE,
    ...options,
  });
  const port = await listen(app);
  const request = (method, p, { body, headers = {}, login = true, origin = true } = {}) =>
    new Promise((resolve, reject) => {
      const h = { ...headers };
      if (login) h.Cookie = `${COOKIE}=good`;
      if (origin && method !== 'GET') h.Origin = `http://127.0.0.1:${port}`;
      const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            buf,
            text: buf.toString('utf8'),
            location: res.headers.location,
          });
        });
      });
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  const get = (p, o) => request('GET', p, o);
  const postForm = (p, fields = {}) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) {
      for (const x of Array.isArray(v) ? v : [v]) params.append(k, x);
    }
    return request('POST', p, {
      body: params.toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  };
  // 送るだけ（読み取りは裏で進む）
  const send = (bytes, name = 'x.png', purpose = 'upload') =>
    request('POST', `/api/pending?purpose=${purpose}`, {
      body: bytes,
      headers: { 'X-File-Name': encodeURIComponent(name) },
    });
  // 送って、裏の読み取りが終わるまで待ち、読み取りの結果（ok・error）を返事に足す
  const upload = async (bytes, name, purpose) => {
    const res = await send(bytes, name, purpose);
    await app.readIdle();
    const data = JSON.parse(res.text);
    if (data.id) {
      const rec = JSON.parse(await readFile(path.join(dataDir, 'pending', `${data.id}.json`)));
      data.ok = Boolean(rec.read);
      data.error = rec.error;
    }
    return { ...res, text: JSON.stringify(data) };
  };
  try {
    await fn({ get, request, postForm, upload, send, dataDir, port, app });
  } finally {
    await close(app);
    await close(portal);
    await rm(dataDir, { recursive: true, force: true });
  }
}
