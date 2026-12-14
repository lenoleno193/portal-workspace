// 開発ポータルのサーバー本体。createPortalServer で作り、テストからも使う
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { loadAuth, verifyLogin, LoginLimiter, SessionStore, SESSION_MS, LOCK_MS } from './auth.js';
import {
  listProjects,
  getProject,
  listDocs,
  resolveDocFile,
  validateNewProject,
  createProjectFiles,
  removeProjectDir,
} from './projects.js';
import { commitNewProject } from './writeback.js';
import {
  loginPage,
  homePage,
  projectsPage,
  projectPage,
  markdownPage,
  notFoundPage,
  pmPage,
  pmLink,
  newProjectPage,
} from './views.js';
import { PmRunner } from './pm.js';
import { loadChat } from './chats.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const defaultRepoDir = path.resolve(here, '..', '..');
export const defaultDataDir = path.join(os.homedir(), '.portal-data');

const COOKIE = 'portal_sid';
const MAX_BODY = 4096;
const MAX_PM_BODY = 64 * 1024; // 日本語は % で書かれて長くなるので広めにとる
const MAX_PM_TEXT = 4000; // 発言の最大の文字数

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

const redirect = (res, to, headers = {}) => send(res, 302, '', { Location: to, ...headers });
const notFound = (res) => send(res, 404, notFoundPage());

function readForm(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

// POST は、同じ出どころ（Origin の host が Host と同じ）のときだけ通す
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || !req.headers.host) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export function createPortalServer(options = {}) {
  const repoDir = options.repoDir ?? process.env.REPO_DIR ?? defaultRepoDir;
  const dataDir = options.dataDir ?? process.env.PORTAL_DATA_DIR ?? defaultDataDir;
  const now = options.now ?? Date.now;
  const limiter = new LoginLimiter(now);
  const sessions = new SessionStore(now);
  const pm = new PmRunner({
    repoDir,
    dataDir,
    claudeBin: options.claudeBin,
    push: options.push,
    timeoutMs: options.pmTimeoutMs,
    env: options.pmEnv,
  });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const method = req.method;

    if (pathname === '/health' && (method === 'GET' || method === 'HEAD')) {
      return send(res, 200, 'ok', { 'Content-Type': 'text/plain; charset=utf-8' });
    }

    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
      return send(res, 405, 'Method Not Allowed', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    if (method === 'POST' && !sameOrigin(req)) {
      return send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain; charset=utf-8' });
    }

    // 見た目の設定はログイン画面でも使うので、ログインなしで返す
    if (pathname === '/style.css' && method !== 'POST') {
      const css = await readFile(path.join(here, 'public', 'style.css'));
      return send(res, 200, css, { 'Content-Type': TYPES['.css'] });
    }

    // ログイン画面とログイン処理
    if (pathname === '/login') {
      return handleLogin(req, res, method);
    }

    const sid = parseCookies(req.headers.cookie)[COOKIE];
    if (!sessions.isValid(sid)) return redirect(res, '/login');

    if (pathname === '/logout' && method === 'POST') {
      sessions.destroy(sid);
      return redirect(res, '/login', { 'Set-Cookie': cookie('', 0) });
    }
    let m = /^\/projects\/([^/]+)\/pm(?:\/(status|cancel))?$/.exec(pathname);
    if (m) return handlePm(req, res, method, m[1], m[2], url);
    if (pathname === '/projects/new') return handleNew(req, res, method);
    if (method === 'POST') return notFound(res);

    // どの画面にも付く「PM に相談」の帯。ポータル全体の話は、ポータルの PM につなぐ
    const current = pathname + url.search;
    const askPortal = { project: 'portal', from: current };
    if (pathname === '/') return send(res, 200, homePage(askPortal));
    if (pathname === '/projects') {
      return send(res, 200, projectsPage(await listProjects(repoDir), askPortal));
    }
    m = /^\/projects\/([^/]+)$/.exec(pathname);
    if (m) {
      const project = await getProject(repoDir, m[1]);
      if (!project) return notFound(res);
      return send(
        res,
        200,
        projectPage(project, await listDocs(project), { project: project.id, from: current }),
      );
    }
    m = /^\/p\/([^/]+)\/docs\/(.+)$/.exec(req.url.split('?')[0]);
    if (m) return handleDoc(res, repoDir, m[1], m[2]);

    return notFound(res);
  }

  function cookie(value, maxAgeSec) {
    return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;
  }

  async function handleLogin(req, res, method) {
    const auth = await loadAuth(dataDir);
    if (method !== 'POST') {
      return send(res, 200, loginPage({ notSet: !auth }));
    }
    if (!auth) return send(res, 200, loginPage({ notSet: true }));
    const wait = limiter.waitSeconds();
    if (wait > 0) return send(res, 429, loginPage({ message: lockMessage(wait) }));
    let form;
    try {
      form = await readForm(req);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const ok = await verifyLogin(auth, form.get('username') ?? '', form.get('password') ?? '');
    if (ok) {
      limiter.succeeded();
      return redirect(res, '/', { 'Set-Cookie': cookie(sessions.create(), SESSION_MS / 1000) });
    }
    limiter.failed();
    const after = limiter.waitSeconds();
    const message = after > 0 ? lockMessage(after) : 'ユーザー名かパスワードが違います';
    return send(res, 401, loginPage({ message }));
  }

  // 戻り先・「見ている画面」は、このポータルの中のパスだけを受け付ける
  function cleanFrom(v) {
    const s = String(v ?? '').slice(0, 200);
    return /^\/(?!\/)[A-Za-z0-9_\-./%?=&]*$/.test(s) ? s : '';
  }

  async function handlePm(req, res, method, name, action, url) {
    const project = await getProject(repoDir, name);
    if (!project) return notFound(res);
    const id = project.id;

    if (action === 'status' && method !== 'POST') {
      const chat = await loadChat(dataDir, id);
      return send(res, 200, JSON.stringify({ ...pm.status(id), messages: chat.messages }), {
        'Content-Type': 'application/json; charset=utf-8',
      });
    }
    if (!action && method !== 'POST') {
      const from = cleanFrom(url.searchParams.get('from'));
      const chat = await loadChat(dataDir, id);
      return send(res, 200, pmPage({ project, chat, status: pm.status(id), from }));
    }
    if (method !== 'POST' || (action && action !== 'cancel')) return notFound(res);

    let form;
    try {
      form = await readForm(req, MAX_PM_BODY);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const from = cleanFrom(form.get('from'));
    const back = pmLink(id, from);
    if (action === 'cancel') {
      pm.cancel(id);
      return redirect(res, back);
    }
    const text = (form.get('text') ?? '').trim();
    if (!text) return redirect(res, back);
    const page = async (status, notice) =>
      send(
        res,
        status,
        pmPage({
          project,
          chat: await loadChat(dataDir, id),
          status: pm.status(id),
          from,
          notice,
          draft: text,
        }),
      );
    if (text.length > MAX_PM_TEXT) {
      return page(400, `長すぎます（${MAX_PM_TEXT} 文字までです）。分けて送ってください`);
    }
    const result = await pm.start(id, text, from);
    if (result.busy) return page(409, '前の返事を待っています。終わってから送ってください');
    return redirect(res, back);
  }

  // プロジェクトを起こす：確かめる → フォルダを作る → commit → PM の最初の発言
  async function handleNew(req, res, method) {
    if (method !== 'POST') return send(res, 200, newProjectPage());
    let form;
    try {
      form = await readForm(req, MAX_PM_BODY);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const values = {
      name: (form.get('name') ?? '').trim(),
      title: (form.get('title') ?? '').trim(),
      idea: form.get('idea') ?? '',
    };
    const fail = (status, error) => send(res, status, newProjectPage({ values, error }));
    const checked = await validateNewProject(repoDir, values);
    if (checked.error) return fail(400, checked.error);
    const { name, title, idea } = checked;

    const made = await createProjectFiles(repoDir, { name, title }, new Date(now()));
    if (made.exists) return fail(400, `「${name}」はもうあります。ほかの名前にしてください`);
    const result = await commitNewProject({ repoDir, name, push: pm.push });
    if (!result.ok) {
      await removeProjectDir(made.dir); // 途中のまま残さない（同じ名前でやり直せるように）
      return fail(500, result.error);
    }
    if (result.pushError) console.error(`push に失敗しました（${name}）：${result.pushError}`);

    const first =
      `新しいプロジェクト『${title}』を起こしました。思いつき：${idea || '（まだ書いていません）'}。` +
      '誰が使うか・何ができたら成功かなどを 1 つずつ質問して、' +
      '決まったら docs/overview.html（概要。共通ルールの資料の書き方に従う）を書いてください。';
    await pm.start(name, first, '/projects/new');
    return redirect(res, pmLink(name, ''));
  }

  async function handleDoc(res, repo, name, rest) {
    const project = await getProject(repo, name);
    if (!project) return notFound(res);
    const file = await resolveDocFile(project, rest.split('/'));
    if (!file) return notFound(res);
    const ext = path.extname(file).toLowerCase();
    const type = TYPES[ext];
    if (!type) return notFound(res);
    const data = await readFile(file);
    if (ext === '.md') {
      return send(res, 200, markdownPage(path.basename(file), data.toString('utf8')));
    }
    return send(res, 200, data, { 'Content-Type': type });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) {
        send(res, 500, 'Internal Server Error', { 'Content-Type': 'text/plain; charset=utf-8' });
      } else res.end();
    });
  });
  return server;
}

function lockMessage(sec) {
  return `${LOCK_MS / 1000} 秒お待ちください（続けて間違えたためです。あと ${sec} 秒）`;
}
