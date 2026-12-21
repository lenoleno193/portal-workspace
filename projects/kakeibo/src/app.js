// アプリ本体。createAppServer で作り、テストからも使う
// /health 以外は、すべてポータルのログインが必要
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdir, chmod } from 'node:fs/promises';
import { createLoginChecker } from './portal-login.js';
import { createStore } from './store.js';
import {
  ModelError,
  createItem,
  findItem,
  link,
  removeItem,
  reorder,
  unlink,
  updateItem,
  usedCategories,
} from './model.js';
import {
  coverPage,
  deletePage,
  formPage,
  itemPage,
  linkPage,
  listPage,
  menuPage,
  messagePage,
} from './view.js';

const HOST_RE = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/;
const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const ID = '([0-9a-f-]{36})';
const ITEM_GET = new RegExp(`^/items/${ID}(?:/(edit|child|link|delete))?$`);
const ITEM_POST = new RegExp(`^/items/${ID}/(edit|child|link|unlink|delete)$`);
const MAX_BODY = 64 * 1024;
const CLIENT_JS = readFileSync(new URL('./client.js', import.meta.url), 'utf8');

// データを置く場所を、自分だけが読み書きできる形（700）で作る。データはここの下だけに置く決まり
export async function ensureDataDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

function readForm(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new ModelError('送られた内容が大きすぎます', 413));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      resolve(Object.fromEntries(new URLSearchParams(text)));
    });
    req.on('error', reject);
  });
}

// options: { title, dataDir, portalUrl, portalPort, cookieName, fetchImpl, now }
export function createAppServer(options = {}) {
  const title = options.title || 'アプリ';
  const store = createStore(options.dataDir, { now: options.clock });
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

  // GET の画面
  async function showPage(path, ctx) {
    if (path === '/') return [200, coverPage({ title, savedAt: await store.lastSaved() })];
    if (path === '/menu') return [200, menuPage({ title })];
    if (path === '/history') {
      return [200, messagePage(title, '準備中です', '/menu')];
    }
    const items = await store.read();
    if (path === '/list') {
      const page = listPage({
        title,
        items,
        query: ctx.query,
        category: ctx.category,
        partial: ctx.partial,
      });
      return [200, page];
    }
    if (path === '/new') {
      const page = formPage({
        title,
        heading: '新規作成',
        action: '/items',
        submit: '保存',
        cancel: '/menu',
        categories: usedCategories(items),
      });
      return [200, page];
    }
    const m = ITEM_GET.exec(path);
    const it = m && findItem(items, m[1]);
    if (!it) return null;
    ctx.id = it.id;
    const base = { title, items, id: it.id };
    switch (m[2]) {
      case undefined:
        return [200, itemPage(base)];
      case 'edit':
        return [200, editForm(it, it, undefined, items)];
      case 'child':
        return [200, childForm(it, {}, undefined, items)];
      case 'link':
        return [200, linkPage(base)];
      default:
        return [200, deletePage(base)];
    }
  }

  const editForm = (it, values, error, items) =>
    formPage({
      categories: usedCategories(items),
      title,
      heading: `${it.name}の編集`,
      action: `/items/${it.id}/edit`,
      values,
      submit: '保存',
      cancel: `/items/${it.id}`,
      error,
    });
  const childForm = (it, values, error, items) =>
    formPage({
      categories: usedCategories(items),
      title,
      heading: `${it.name}に内訳を追加`,
      action: `/items/${it.id}/child`,
      values,
      kindFixed: true,
      submit: '追加',
      cancel: `/items/${it.id}`,
      error,
    });

  // POST の操作。戻り値は、移動先
  async function change(path, form) {
    if (path === '/items') {
      const { item } = await store.update((items) => createItem(items, form));
      return `/items/${item.id}`;
    }
    const m = ITEM_POST.exec(path);
    if (!m) return null;
    const [, id, action] = m;
    if (action === 'child') {
      const { item } = await store.update((items) => createItem(items, form, id));
      return `/items/${item.id}`;
    }
    let back = `/items/${id}`;
    await store.update((items) => {
      const parent = findItem(items, id)?.parentId;
      switch (action) {
        case 'edit':
          return updateItem(items, id, form);
        case 'link':
          return link(items, id, form.parentId);
        case 'unlink':
          return unlink(items, id);
        default:
          back = parent ? `/items/${parent}` : '/list';
          return removeItem(items, id);
      }
    });
    return back;
  }

  // 入力の誤りは、入れた値を残したまま、同じ画面に理由を出す
  async function errorPage(path, form, err) {
    const items = await store.read();
    const m = ITEM_POST.exec(path);
    const it = m && findItem(items, m[1]);
    if (path === '/items') {
      return formPage({
        title,
        heading: '新規作成',
        action: '/items',
        values: form,
        submit: '保存',
        cancel: '/menu',
        error: err.message,
        categories: usedCategories(items),
      });
    }
    if (!it) return null;
    if (m[2] === 'edit') return editForm(it, form, err.message, items);
    if (m[2] === 'child') return childForm(it, form, err.message, items);
    if (m[2] === 'link') return linkPage({ title, items, id: it.id, error: err.message });
    return itemPage({ title, items, id: it.id, error: err.message });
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

    const htmlHeader = { 'Content-Type': 'text/html; charset=utf-8' };
    const path = url.pathname;

    if (head && path === '/client.js') {
      const js = { 'Content-Type': 'text/javascript; charset=utf-8' };
      return send(res, 200, method === 'HEAD' ? '' : CLIENT_JS, js);
    }

    if (head) {
      const page = await showPage(path, {
        query: url.searchParams.get('q') ?? '',
        category: url.searchParams.get('c') ?? '',
        partial: url.searchParams.has('part'),
      });
      if (!page) return send(res, 404, 'Not Found');
      return send(res, page[0], method === 'HEAD' ? '' : page[1], htmlHeader);
    }

    if (method === 'POST') {
      if (path === '/api/ping') {
        return send(res, 200, '{"ok":true}', { 'Content-Type': 'application/json; charset=utf-8' });
      }
      let form;
      try {
        form = await readForm(req);
        if (path === '/reorder') {
          // 並び替え：parentId（空なら一覧の木）の直下の子の並び。ids はコンマ区切り
          const ids = (form.ids ?? '').split(',').filter(Boolean);
          await store.update((items) => reorder(items, form.parentId, ids));
          return send(res, 204);
        }
        const to = await change(path, form);
        if (!to) return send(res, 404, 'Not Found');
        return send(res, 303, '', { Location: to });
      } catch (err) {
        if (!(err instanceof ModelError)) throw err;
        if (err.status === 400 || err.status === 409) {
          const page = await errorPage(path, form ?? {}, err);
          if (page) return send(res, err.status, page, htmlHeader);
        }
        return send(res, err.status, err.message);
      }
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
