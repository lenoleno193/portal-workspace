// テスト用の道具：一時フォルダ、サーバー起動、生の HTTP 送信
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPortalServer } from '../app.js';
import { saveAuth } from '../auth.js';

export async function makeEnv({ withAuth = true } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-test-'));
  const repoDir = path.join(root, 'repo');
  const dataDir = path.join(root, 'data');
  await mkdir(path.join(repoDir, 'portal', 'docs'), { recursive: true });
  await mkdir(path.join(repoDir, 'projects', 'alpha', 'docs'), { recursive: true });
  await writeFile(path.join(repoDir, 'projects', '.gitkeep'), '');
  await writeFile(path.join(repoDir, 'portal', 'docs', 'design.html'), '<h1>設計</h1>');
  await writeFile(path.join(repoDir, 'projects', 'alpha', 'docs', 'overview.html'), '<p>概要</p>');
  await writeFile(path.join(repoDir, 'projects', 'alpha', 'docs', 'note.md'), '# メモ <b>');
  await writeFile(path.join(repoDir, 'projects', 'alpha', 'secret.txt'), 'ひみつ');
  if (withAuth) await saveAuth(dataDir, 'admin', 'test-password-1');
  return { root, repoDir, dataDir, cleanup: () => rm(root, { recursive: true, force: true }) };
}

export async function startServer(options) {
  const server = createPortalServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// 生のパスをそのまま送る（.. や %2e が直されないように）
export function request(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () =>
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

export function postLogin(port, username, password) {
  const body = new URLSearchParams({ username, password }).toString();
  return request(port, {
    method: 'POST',
    path: '/login',
    headers: {
      Origin: `http://127.0.0.1:${port}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(body),
    },
    body,
  });
}

// ログインして Cookie を返す
export async function login(port) {
  const res = await postLogin(port, 'admin', 'test-password-1');
  return res.headers['set-cookie'][0].split(';')[0];
}
