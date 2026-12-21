// アプリ本体。createAppServer で作り、テストからも使う
// /health 以外は、すべてポータルのログインが必要
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdir, chmod } from 'node:fs/promises';
import { createLoginChecker, pickCookie } from './portal-login.js';
import { createStore } from './store.js';
import {
  ModelError,
  createItem,
  createPerson,
  findItem,
  findPerson,
  itemsOfPerson,
  link,
  removeItem,
  removePerson,
  renamePerson,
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
  peoplePage,
  personDeletePage,
  personFormPage,
} from './view.js';

// いま選んでいる人を覚える印（画面の見た目のためだけ。見える範囲はサーバーが毎回この人に絞る）
const PERSON_COOKIE = 'kakeibo_person';
const NOT_FOUND = '見つかりません';
const PERSON_GET = new RegExp('^/people/([0-9a-f-]{36})/(edit|delete)$');
const PERSON_POST = new RegExp('^/people/([0-9a-f-]{36})/(select|edit|delete)$');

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

  // 選んだ人の項目だけに絞って更新する。fn は絞った項目の配列を受け取り、新しい配列か { items, ... } を返す
  const updateScoped = (personId, fn) =>
    store.update((state) => {
      const out = fn(itemsOfPerson(state.items, personId));
      const next = Array.isArray(out) ? { items: out } : out;
      const rest = state.items.filter((it) => it.personId !== personId);
      return { ...next, people: state.people, items: [...rest, ...next.items] };
    });

  const goPeople = [302, '', { Location: '/people' }];

  // 人を選ぶ・追加・編集・削除の画面
  async function showPeople(path, state) {
    if (path === '/people') {
      const counts = {};
      for (const it of state.items) counts[it.personId] = (counts[it.personId] ?? 0) + 1;
      return [200, peoplePage({ title, people: state.people, counts })];
    }
    if (path === '/people/new') return [200, newPersonForm()];
    const m = PERSON_GET.exec(path);
    const who = m && findPerson(state.people, m[1]);
    if (!who) return null;
    if (m[2] === 'edit') return [200, editPersonForm(who, who.name)];
    return [200, deletePersonPage(who, state.items)];
  }

  const newPersonForm = (name = '', error) =>
    personFormPage({
      title,
      heading: '人を追加',
      action: '/people',
      name,
      submit: '追加',
      error,
    });
  const editPersonForm = (who, name, error) =>
    personFormPage({
      title,
      heading: `${who.name}の編集`,
      action: `/people/${who.id}/edit`,
      name,
      submit: '保存',
      error,
    });
  const deletePersonPage = (who, items, error) =>
    personDeletePage({
      title,
      person: who,
      count: itemsOfPerson(items, who.id).length,
      error,
    });

  // GET の画面。scope は { person, items }（人を選んでいなければ null）
  async function showPage(path, ctx, state, scope) {
    if (path === '/') return [200, coverPage({ title, savedAt: await store.lastSaved() })];
    if (path === '/people' || path.startsWith('/people/')) return showPeople(path, state);
    if (!scope) {
      const known = ['/menu', '/history', '/list', '/new'].includes(path) || ITEM_GET.test(path);
      return known ? goPeople : null;
    }
    const { person, items } = scope;
    if (path === '/menu') return [200, menuPage({ title, person })];
    if (path === '/history') {
      return [200, messagePage(title, '準備中です', '/menu', person)];
    }
    if (path === '/list') {
      const page = listPage({
        title,
        person,
        items,
        query: ctx.query,
        category: ctx.category,
        partial: ctx.partial,
      });
      return [200, page];
    }
    if (path === '/new') return [200, newForm(scope)];
    const m = ITEM_GET.exec(path);
    const it = m && findItem(items, m[1]);
    if (!it) return null;
    const base = { title, person, items, id: it.id };
    switch (m[2]) {
      case undefined:
        return [200, itemPage(base)];
      case 'edit':
        return [200, editForm(it, it, undefined, scope)];
      case 'child':
        return [200, childForm(it, {}, undefined, scope)];
      case 'link':
        return [200, linkPage(base)];
      default:
        return [200, deletePage(base)];
    }
  }

  const newForm = ({ person, items }, values, error) =>
    formPage({
      title,
      person,
      heading: '新規作成',
      action: '/items',
      values,
      submit: '保存',
      cancel: '/menu',
      error,
      categories: usedCategories(items),
    });
  const editForm = (it, values, error, { person, items }) =>
    formPage({
      categories: usedCategories(items),
      title,
      person,
      heading: `${it.name}の編集`,
      action: `/items/${it.id}/edit`,
      values,
      submit: '保存',
      cancel: `/items/${it.id}`,
      error,
    });
  const childForm = (it, values, error, { person, items }) =>
    formPage({
      categories: usedCategories(items),
      title,
      person,
      heading: `${it.name}に内訳を追加`,
      action: `/items/${it.id}/child`,
      values,
      kindFixed: true,
      submit: '追加',
      cancel: `/items/${it.id}`,
      error,
    });

  // POST の操作。戻り値は、移動先
  // 人の操作の戻り値は [移動先, 追加で付ける見出し]
  async function changePeople(path, form) {
    if (path === '/people') {
      await store.update((s) => ({ ...s, people: createPerson(s.people, form).people }));
      return ['/people'];
    }
    const m = PERSON_POST.exec(path);
    if (!m) return null;
    const [, id, action] = m;
    const exists = findPerson((await store.read()).people, id);
    if (!exists) throw new ModelError(NOT_FOUND, 404);
    if (action === 'select') {
      const cookie = `${PERSON_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax`;
      return ['/menu', { 'Set-Cookie': cookie }];
    }
    if (action === 'edit') {
      await store.update((s) => ({ ...s, people: renamePerson(s.people, id, form) }));
    } else {
      await store.update((s) => removePerson(s, id, form.confirm));
    }
    return ['/people'];
  }

  async function change(path, form, person) {
    if (path === '/items') {
      const { item } = await updateScoped(person.id, (items) =>
        createItem(items, form, null, person.id),
      );
      return `/items/${item.id}`;
    }
    const m = ITEM_POST.exec(path);
    if (!m) return null;
    const [, id, action] = m;
    if (action === 'child') {
      const { item } = await updateScoped(person.id, (items) =>
        createItem(items, form, id, person.id),
      );
      return `/items/${item.id}`;
    }
    let back = `/items/${id}`;
    await updateScoped(person.id, (items) => {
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
  async function errorPage(path, form, err, person) {
    const state = await store.read();
    if (path === '/people') return newPersonForm(form.name, err.message);
    const pm = PERSON_POST.exec(path);
    if (pm) {
      const who = findPerson(state.people, pm[1]);
      if (!who) return null;
      if (pm[2] === 'edit') return editPersonForm(who, form.name, err.message);
      return deletePersonPage(who, state.items, err.message);
    }
    if (!person) return null;
    const scope = { person, items: itemsOfPerson(state.items, person.id) };
    const { items } = scope;
    const m = ITEM_POST.exec(path);
    const it = m && findItem(items, m[1]);
    if (path === '/items') return newForm(scope, form, err.message);
    if (!it) return null;
    const base = { title, person, items, id: it.id, error: err.message };
    if (m[2] === 'edit') return editForm(it, form, err.message, scope);
    if (m[2] === 'child') return childForm(it, form, err.message, scope);
    if (m[2] === 'link') return linkPage(base);
    return itemPage(base);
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

    // いま選んでいる人（印が無い・消えた人のときは null）
    const state = await store.read();
    const person = findPerson(state.people, pickCookie(req.headers.cookie, PERSON_COOKIE));

    if (head) {
      const scope = person ? { person, items: itemsOfPerson(state.items, person.id) } : null;
      const ctx = {
        query: url.searchParams.get('q') ?? '',
        category: url.searchParams.get('c') ?? '',
        partial: url.searchParams.has('part'),
      };
      const page = await showPage(path, ctx, state, scope);
      if (!page) return send(res, 404, NOT_FOUND);
      const extra = page[2] ?? htmlHeader;
      return send(res, page[0], method === 'HEAD' ? '' : page[1], extra);
    }

    if (method === 'POST') {
      if (path === '/api/ping') {
        return send(res, 200, '{"ok":true}', { 'Content-Type': 'application/json; charset=utf-8' });
      }
      let form;
      try {
        form = await readForm(req);
        if (path === '/people' || path.startsWith('/people/')) {
          const done = await changePeople(path, form);
          if (!done) return send(res, 404, NOT_FOUND);
          return send(res, 303, '', { Location: done[0], ...done[1] });
        }
        if (!person) return send(res, 303, '', { Location: '/people' });
        if (path === '/reorder') {
          // 並び替え：parentId（空なら一覧の木）の直下の子の並び。ids はコンマ区切り。選んだ人の項目だけ
          const ids = (form.ids ?? '').split(',').filter(Boolean);
          await updateScoped(person.id, (items) => reorder(items, form.parentId, ids));
          return send(res, 204);
        }
        const to = await change(path, form, person);
        if (!to) return send(res, 404, NOT_FOUND);
        return send(res, 303, '', { Location: to });
      } catch (err) {
        if (!(err instanceof ModelError)) throw err;
        if (err.status === 400 || err.status === 409) {
          const page = await errorPage(path, form ?? {}, err, person);
          if (page) return send(res, err.status, page, htmlHeader);
        }
        return send(res, err.status, err.status === 404 ? NOT_FOUND : err.message);
      }
    }
    return send(res, 404, NOT_FOUND);
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, 'Internal Server Error');
      else res.end();
    });
  });
}
