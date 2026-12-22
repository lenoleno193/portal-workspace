// アプリ本体。createAppServer で作り、テストからも使う
// /health 以外は、すべてポータルのログインが必要
import http from 'node:http';
import { mkdir, chmod } from 'node:fs/promises';
import { createLoginChecker } from './portal-login.js';
import { openDb } from './db.js';
import { readImage, describeItems } from './reader.js';
import { SCREENS, layout } from './views.js';
import { createReadQueue } from './queue.js';
import { uploadRoutes } from './uploads.js';
import { reviewRoutes } from './review.js';
import { templateRoutes } from './templates.js';
import { appointmentRoutes } from './appointments.js';
import { costRoutes } from './costs.js';
import { labRoutes } from './labs.js';
import { medicineRoutes } from './medicines.js';
import { manualRoutes } from './manual.js';
import { homeRoutes } from './home.js';

export { SCREENS };

const HOST_RE = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/;
const CSP =
  "default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

// データを置く場所を、自分だけが読み書きできる形（700）で作る。データはここの下だけに置く決まり
export async function ensureDataDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

// options: { title, dataDir, portalUrl, portalPort, cookieName, fetchImpl, now, readImage, describeItems }
export function createAppServer(options = {}) {
  const title = options.title ?? 'アプリ';
  const portalPort = Number(options.portalPort) || 8800;
  const portalUrl = options.portalUrl ?? `http://127.0.0.1:${portalPort}`;
  const cookieName = options.cookieName ?? `portal_sid_${portalPort}`;
  const isLoggedIn = createLoginChecker({
    portalUrl,
    cookieName,
    fetchImpl: options.fetchImpl,
    now: options.now,
  });

  // 画面ごとの処理に渡す道具
  const ctx = {
    title,
    dataDir: options.dataDir,
    now: () => new Date(options.now ? options.now() : Date.now()),
    readImage: options.readImage ?? readImage,
    describeItems: options.describeItems ?? describeItems,
    openDb: () => openDb(options.dataDir),
    page: (currentPath, heading, body, extra = {}) => ({
      html: layout({ appTitle: title, heading, currentPath, body, ...extra }),
    }),
  };
  if (options.dataDir) {
    ctx.queue = createReadQueue({ dataDir: options.dataDir, readImage: ctx.readImage });
    ctx.queue.kick(); // 再起動のあと、読み取っていない画像を続きから読む
  }
  const routes = options.dataDir
    ? [
        ...uploadRoutes(ctx),
        ...reviewRoutes(ctx),
        ...templateRoutes(ctx),
        ...appointmentRoutes(ctx),
        ...costRoutes(ctx),
        ...labRoutes(ctx),
        ...medicineRoutes(ctx),
        ...manualRoutes(ctx),
        ...homeRoutes(ctx),
      ]
    : [];

  const send = (res, status, body = '', headers = {}) => {
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': CSP,
      ...headers,
    });
    res.end(body);
  };

  // 画面の処理の結果を返事にする
  function respond(res, result, isHead) {
    if (result.redirect) return send(res, 303, '', { Location: result.redirect });
    if (result.html !== undefined) {
      return send(res, result.status ?? 200, isHead ? '' : result.html, {
        'Content-Type': 'text/html; charset=utf-8',
      });
    }
    if (result.json !== undefined) {
      return send(res, result.status ?? 200, JSON.stringify(result.json), {
        'Content-Type': 'application/json; charset=utf-8',
      });
    }
    if (result.file !== undefined) {
      return send(res, 200, isHead ? '' : result.file, { 'Content-Type': result.type });
    }
    return send(res, result.status ?? 200, result.text ?? '');
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const method = req.method;
    const head = method === 'GET' || method === 'HEAD';

    // 見張り用。ログインなし
    if (url.pathname === '/health' && head) return send(res, 200, 'ok');

    // Host は形を確かめてから使う（ログイン画面への戻り先に使うため）
    const hostMatch = HOST_RE.exec(req.headers.host ?? '');
    if (!hostMatch) return send(res, 400, 'Bad Request');

    // 書き込み（GET・HEAD 以外）は、Origin が自分の Host と一致するときだけ。無い場合も断る
    if (!head) {
      let same = false;
      try {
        same = Boolean(req.headers.origin) && new URL(req.headers.origin).host === req.headers.host;
      } catch {
        same = false;
      }
      if (!same) return send(res, 403, 'Forbidden');
    }

    if (!(await isLoggedIn(req.headers.cookie))) {
      if (head && !url.pathname.startsWith('/api/')) {
        // 見ているホスト名のまま、番号だけポータルにして、ログイン画面へ
        return send(res, 302, '', { Location: `http://${hostMatch[1]}:${portalPort}/login` });
      }
      return send(res, 401, 'Unauthorized');
    }

    const lookup = method === 'HEAD' ? 'GET' : method;
    for (const route of routes) {
      if (route.method !== lookup) continue;
      const match = route.re.exec(url.pathname);
      if (!match) continue;
      const result = await route.handler(req, res, { url, match });
      return respond(res, result, method === 'HEAD');
    }

    // 書き込みの確認用（Origin の確認とログインを通ったものだけが来る）
    if (method === 'POST' && url.pathname === '/api/ping') {
      return send(res, 200, '{"ok":true}', { 'Content-Type': 'application/json; charset=utf-8' });
    }

    // まだ中身のない画面は「準備中」
    const screen = head ? SCREENS.find((s) => s.path === url.pathname) : undefined;
    if (screen) {
      return respond(
        res,
        ctx.page(screen.path, screen.name, '<div class="card"><p>準備中</p></div>'),
        method === 'HEAD',
      );
    }
    return send(res, 404, 'Not Found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, 'Internal Server Error');
      else res.end();
    });
  });
  // 裏の読み取りが全部終わるまで待つ（テスト用）
  server.readIdle = () => ctx.queue?.idle() ?? Promise.resolve();
  return server;
}
