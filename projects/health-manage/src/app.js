// アプリ本体。createAppServer で作り、テストからも使う
// /health 以外は、すべてポータルのログインが必要
import http from 'node:http';
import { mkdir, chmod } from 'node:fs/promises';
import { createLoginChecker } from './portal-login.js';

const HOST_RE = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/;
const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// データを置く場所を、自分だけが読み書きできる形（700）で作る。データはここの下だけに置く決まり
export async function ensureDataDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

export const SCREENS = [
  { path: '/', name: 'ホーム' },
  { path: '/appointments', name: '予約' },
  { path: '/labs', name: '採血' },
  { path: '/costs', name: '医療費' },
  { path: '/uploads', name: '画像アップロード' },
  { path: '/templates', name: 'テンプレート' },
];

// 枠（メニューつき）。スマホは下に固定、PC は左に縦に出す。中身は今は「準備中」
function pageHtml(appTitle, screen) {
  const nav = SCREENS.map(
    (s) =>
      `<a href="${s.path}"${s.path === screen.path ? ' aria-current="page"' : ''}>${esc(s.name)}</a>`,
  ).join('');
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(screen.name)} - ${esc(appTitle)}</title>
<style>
body { margin: 0; font-family: sans-serif; line-height: 1.7; color: #222; background: #f6f7f9; }
main { max-width: 640px; margin: 0 auto; padding: 24px 16px 96px; }
h1 { font-size: 1.4rem; }
.card { background: #fff; border-radius: 8px; padding: 16px; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15); }
nav { position: fixed; left: 0; right: 0; bottom: 0; display: flex; background: #fff; border-top: 1px solid #cbd2d9; }
nav a { flex: 1; padding: 12px 2px; text-align: center; font-size: 0.75rem; color: #444; text-decoration: none; }
nav a[aria-current] { color: #1f7a5c; font-weight: 700; background: #e3f4ee; }
@media (min-width: 800px) {
  nav { top: 0; right: auto; bottom: 0; width: 200px; flex-direction: column; border-top: 0; border-right: 1px solid #cbd2d9; padding-top: 16px; }
  nav a { flex: none; padding: 12px 20px; text-align: left; font-size: 1rem; }
  main { margin-left: 200px; max-width: none; padding: 24px 32px; }
}
</style>
</head>
<body>
<nav aria-label="メニュー">${nav}</nav>
<main>
<h1>${esc(screen.name)}</h1>
<div class="card"><p>準備中</p></div>
</main>
</body>
</html>
`;
}

// options: { title, portalUrl, portalPort, cookieName, fetchImpl, now }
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

    const screen = head ? SCREENS.find((s) => s.path === url.pathname) : undefined;
    if (screen) {
      return send(res, 200, method === 'HEAD' ? '' : pageHtml(title, screen), {
        'Content-Type': 'text/html; charset=utf-8',
      });
    }
    // 書き込みの例（Origin の確認とログインを通ったものだけが来る）。使わなければ消してよい
    if (method === 'POST' && url.pathname === '/api/ping') {
      return send(res, 200, '{"ok":true}', { 'Content-Type': 'application/json; charset=utf-8' });
    }
    return send(res, 404, 'Not Found');
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, 'Internal Server Error');
      else res.end();
    });
  });
}
