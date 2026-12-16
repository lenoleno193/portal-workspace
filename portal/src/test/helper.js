// テスト用の道具：一時フォルダ、サーバー起動、生の HTTP 送信
import { execFileSync } from 'node:child_process';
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
  return {
    root,
    repoDir,
    dataDir,
    cleanup: () => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

export async function startServer(options) {
  // 使用率の取り直しは、試験では既定で切る（偽の claude の呼び出し回数が狂わないように）
  const server = createPortalServer({
    ...options,
    usageOptions: { enabled: false, ...options?.usageOptions },
  });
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

// 直す担当の試験用：git の入ったリポジトリ（portal/src に小さな試作サーバーと value.txt がある）

export const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd })
    .toString()
    .trim();

const fakeServer = `import http from 'node:http';
http
  .createServer((req, res) => {
    res.end(req.url === '/health' ? 'ok' : 'trial');
  })
  .listen(Number(process.env.PORT), '127.0.0.1');
`;

export async function makeGitEnv() {
  const env = await makeEnv();
  const src = path.join(env.repoDir, 'portal', 'src');
  await mkdir(src, { recursive: true });
  await writeFile(
    path.join(src, 'package.json'),
    JSON.stringify({ name: 'mini', private: true, scripts: { test: 'true', lint: 'true' } }),
  );
  await writeFile(path.join(src, 'server.js'), fakeServer);
  await writeFile(path.join(src, 'value.txt'), 'good');
  await writeFile(path.join(src, '.gitignore'), 'node_modules\n');
  git(env.repoDir, 'init', '-q');
  git(env.repoDir, 'config', 'core.autocrlf', 'false');
  git(env.repoDir, 'config', 'user.name', 't');
  git(env.repoDir, 'config', 'user.email', 't@example.com');
  git(env.repoDir, 'add', '-A');
  git(env.repoDir, 'commit', '-q', '-m', 'first');
  return env;
}

// 空いている番号を 1 つ借りる
export function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

export async function waitFor(fn, ms = 15000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('待っても条件が満たされませんでした');
    await new Promise((r) => setTimeout(r, 50));
  }
}

// アプリの試験用：ひな形（偽の小さなサーバー）と、アプリのプロジェクトの入った git リポジトリ
const templateServer = `import http from 'node:http';
http
  .createServer((req, res) => {
    if (req.url === '/health') return res.end('ok');
    const e = process.env;
    res.end(
      JSON.stringify({
        PORT: e.PORT,
        APP_DATA_DIR: e.APP_DATA_DIR,
        PORTAL_URL: e.PORTAL_URL,
        PORTAL_PORT: e.PORTAL_PORT,
        PORTAL_COOKIE: e.PORTAL_COOKIE,
        token: Boolean(e.CLAUDE_CODE_OAUTH_TOKEN),
        anthropic: Object.keys(e).filter((k) => k.startsWith('ANTHROPIC_')),
        cwd: process.cwd(),
      }),
    );
  })
  .listen(Number(process.env.PORT), '127.0.0.1');
`;

export async function makeAppEnv({
  projects = { alpha: { title: 'アルファ', app: { kind: 'web' } } },
} = {}) {
  const env = await makeEnv();
  const tpl = path.join(env.repoDir, 'portal', 'template', 'web');
  await mkdir(tpl, { recursive: true });
  await writeFile(
    path.join(tpl, 'package.json'),
    JSON.stringify({ name: 'tpl', private: true, scripts: { test: 'true', lint: 'true' } }),
  );
  await writeFile(path.join(tpl, 'server.js'), templateServer);
  await writeFile(path.join(tpl, 'value.txt'), 'good');
  await writeFile(path.join(tpl, 'app-info.json'), '{"title":"アプリ"}\n');
  await mkdir(path.join(tpl, 'node_modules', 'x'), { recursive: true });
  await writeFile(path.join(tpl, 'node_modules', 'x', 'i.js'), 'x'); // 写されないこと
  await writeFile(path.join(tpl, '.gitignore'), 'node_modules\n');
  for (const [name, json] of Object.entries(projects)) {
    await mkdir(path.join(env.repoDir, 'projects', name, 'docs'), { recursive: true });
    await writeFile(
      path.join(env.repoDir, 'projects', name, 'project.json'),
      JSON.stringify(json, null, 2) + '\n',
    );
  }
  // portal/src は、ポータル自身の流れが動くための最小のもの
  const src = path.join(env.repoDir, 'portal', 'src');
  await mkdir(src, { recursive: true });
  await writeFile(
    path.join(src, 'package.json'),
    JSON.stringify({ name: 'mini', private: true, scripts: { test: 'true', lint: 'true' } }),
  );
  await writeFile(path.join(src, 'server.js'), templateServer);
  await writeFile(path.join(src, 'value.txt'), 'good');
  git(env.repoDir, 'init', '-q');
  git(env.repoDir, 'config', 'core.autocrlf', 'false');
  git(env.repoDir, 'config', 'user.name', 't');
  git(env.repoDir, 'config', 'user.email', 't@example.com');
  git(env.repoDir, 'add', '-A');
  git(env.repoDir, 'commit', '-q', '-m', 'first');
  return env;
}
