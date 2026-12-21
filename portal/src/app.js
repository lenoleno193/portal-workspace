// 開発ポータルのサーバー本体。createPortalServer で作り、テストからも使う
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import {
  loadAuth,
  verifyLogin,
  authMark,
  LoginLimiter,
  SessionStore,
  SESSION_MS,
  LOCK_MS,
} from './auth.js';
import {
  listProjects,
  getProject,
  readKindOf,
  kindRefusal,
  KIND_LABELS,
  PORTAL_ID,
  listDocs,
  resolveDocFile,
  validateNewProject,
  createProjectFiles,
  removeProjectDir,
} from './projects.js';
import { commitNewProject, setProjectKind } from './writeback.js';
import {
  loginPage,
  homePage,
  projectsPage,
  projectPage,
  markdownPage,
  notFoundPage,
  pmPage,
  kindCardHtml,
  pmLink,
  newProjectPage,
  chatHtml,
  taskPlacement,
  wishesPage,
  wishesParts,
  wishesLink,
  usageHtml,
  USAGE_MARK,
  fillMarks,
  pickDoc,
} from './views.js';
import {
  loadWishes,
  addWish,
  removeWish,
  pickSaved,
  markMaking,
  applyTaskState,
  buildBatchInstruction,
} from './wishes.js';
import { PmRunner } from './pm.js';
import { loadChat, saveChat } from './chats.js';
import { TaskManager, STATES, hostNameOf } from './tasks.js';
import { MAX_REQUEST_TEXT } from './requests.js';
import { UsageMonitor, usageDisplay } from './usage.js';
import {
  MAX_UPLOAD_BODY,
  IMAGE_TYPES,
  parseMultipart,
  checkImages,
  saveImages,
  resolveUpload,
} from './uploads.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const defaultRepoDir = path.resolve(here, '..', '..');
export const defaultDataDir = path.join(os.homedir(), '.portal-data');

// ログインの印の名前。ブラウザは番号（ポート）が違っても同じ住所なら印を共有するので、
// 本番（8800）と試作（8801）で上書きし合わないよう、名前に番号を入れる
export const cookieNameFor = (port) => `portal_sid_${port || 8800}`;
const COOKIE = cookieNameFor(process.env.PORT);
const MAX_BODY = 4096;
const JSON_TYPE = { 'Content-Type': 'application/json; charset=utf-8' };
const MAX_PM_BODY = 64 * 1024; // 日本語は % で書かれて長くなるので広めにとる
const MAX_PM_TEXT = 4000; // 発言の最大の文字数

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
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

// ログイン後の画面にあるメーターの印・左の列の一覧の印（layout が入れる）を、今の値の HTML に差し替える
function send(res, status, body, headers = {}) {
  if (typeof body === 'string' && res.usageHtml && body.includes(USAGE_MARK)) {
    body = body.replace(USAGE_MARK, () => res.usageHtml());
  }
  // 左の列のプロジェクトの一覧・プロジェクト名の横の札の印
  if (typeof body === 'string' && res.fillMarks && body.includes('<!--')) {
    body = res.fillMarks(body);
  }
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

function readBody(req, limit) {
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
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readForm(req, limit = MAX_BODY) {
  return new URLSearchParams((await readBody(req, limit)).toString('utf8'));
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
  const sessions = new SessionStore(now, { dir: dataDir });
  const pm = new PmRunner({
    repoDir,
    dataDir,
    claudeBin: options.claudeBin,
    push: options.push,
    timeoutMs: options.pmTimeoutMs,
    env: options.pmEnv,
  });
  const tasks = new TaskManager({
    repoDir,
    dataDir,
    claudeBin: options.claudeBin,
    push: options.push,
    now: options.now,
    env: options.pmEnv,
    onState: (task) => applyTaskState(dataDir, task, now()),
    ...options.taskOptions,
  });

  // 使用率の確認（claude の呼び出し）。画面を見ている人がいるときだけ取り直す
  const usage = new UsageMonitor({
    dataDir,
    claudeBin: options.claudeBin,
    env: options.pmEnv,
    now: options.now,
    ...options.usageOptions,
  });
  const usageView = () => usageDisplay(usage.get(), now());

  // 埋め込み（右の PM）・JSON・資料そのものには、左の列がない
  function needsShell(pathname, url) {
    if (url.searchParams.get('embed') === '1') return false;
    if (/^\/usage|\/status$|^\/logout$|^\/projects\/[^/]+\/uploads\//.test(pathname)) return false;
    return !pathname.startsWith('/p/') || pathname.toLowerCase().endsWith('.md');
  }

  async function handle(req, res) {
    res.usageHtml = () => usageHtml(usageView());
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const method = req.method;

    if (pathname === '/health' && (method === 'GET' || method === 'HEAD')) {
      return send(res, 200, 'ok', { 'Content-Type': 'text/plain; charset=utf-8' });
    }

    // アプリが「ログイン済みか」を確かめに来る入口。リダイレクトはしない（204 か 401）
    if (pathname === '/api/session' && (method === 'GET' || method === 'HEAD')) {
      await sessions.ready();
      const sid = parseCookies(req.headers.cookie)[COOKIE];
      const ok = sessions.isValid(sid, authMark(await loadAuth(dataDir)));
      res.writeHead(ok ? 204 : 401, {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end();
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

    // セッションは保存してあるので、読み終わってから調べる。パスワードが変わっていれば無効
    await sessions.ready();
    const sid = parseCookies(req.headers.cookie)[COOKIE];
    if (!sessions.isValid(sid, authMark(await loadAuth(dataDir)))) return redirect(res, '/login');

    // 左の列の一覧と札のために、プロジェクトの一覧と動いている作業を用意する（画面の HTML を返すときだけ）
    if (needsShell(pathname, url)) {
      const projects = await listProjects(repoDir);
      await tasks.refresh();
      const live = liveView(req);
      res.fillMarks = (html) => fillMarks(html, { projects, live });
    }

    if (pathname === '/usage.js' && method !== 'POST') {
      const js = await readFile(path.join(here, 'public', 'usage.js'));
      return send(res, 200, js, { 'Content-Type': TYPES['.js'] });
    }
    if (pathname === '/usage' && method !== 'POST') {
      return send(res, 200, JSON.stringify(usageView()), JSON_TYPE);
    }
    if (pathname === '/usage/refresh') {
      if (method !== 'POST') return notFound(res);
      usage.refresh();
      return send(res, 200, JSON.stringify(usageDisplay(usage.snapshot(), now())), JSON_TYPE);
    }
    if (pathname === '/logout' && method === 'POST') {
      sessions.destroy(sid);
      await sessions.saved();
      return redirect(res, '/login', { 'Set-Cookie': cookie('', 0) });
    }
    let m = /^\/projects\/([^/]+)\/pm(?:\/(status|cancel))?$/.exec(pathname);
    if (m) return handlePm(req, res, method, m[1], m[2], url);
    m = /^\/projects\/([^/]+)\/uploads\/([^/]+)$/.exec(pathname);
    if (m && method !== 'POST') return handleUpload(res, m[1], m[2]);
    m = /^\/projects\/([^/]+)\/pm\/request$/.exec(pathname);
    if (m) return handleRequest(req, res, method, m[1], url);
    m = /^\/projects\/([^/]+)\/pm\/wish$/.exec(pathname);
    if (m) return handleChatWish(req, res, method, m[1], url);
    m = /^\/projects\/([^/]+)\/pm\/reject$/.exec(pathname);
    if (m) return handleChatReject(req, res, method, m[1], url);
    m = /^\/projects\/([^/]+)\/wishes(?:\/(add|make|delete|status))?$/.exec(pathname);
    if (m) return handleWishes(req, res, method, m[1], m[2]);
    m = /^\/projects\/([^/]+)\/task\/([A-Za-z0-9-]+)\/(reflect|cancel|try|try-send)$/.exec(
      pathname,
    );
    if (m) return handleTask(req, res, method, m[1], m[2], m[3], url);
    m = /^\/projects\/([^/]+)\/kind$/.exec(pathname);
    if (m) return handleKind(req, res, method, m[1], url);
    if (pathname === '/projects/new') return handleNew(req, res, method);
    if (method === 'POST') return notFound(res);

    // どの画面にも付く「PM に相談」の帯。ポータル全体の話は、ポータルの PM につなぐ
    const current = pathname + url.search;
    const askPortal = { project: 'portal', from: current };
    if (pathname === '/') {
      await tasks.refresh();
      return send(res, 200, homePage(askPortal, await listProjects(repoDir), liveView(req)));
    }
    if (pathname === '/projects') {
      await tasks.refresh();
      return send(res, 200, projectsPage(await listProjects(repoDir), askPortal, liveView(req)));
    }
    m = /^\/projects\/([^/]+)(\/docs)?$/.exec(pathname);
    if (m) {
      const project = await getProject(repoDir, m[1]);
      if (!project) return notFound(res);
      await tasks.refresh();
      const docs = await listDocs(project);
      const opts = await overviewOpts(req, project);
      if (m[2]) {
        // PC の「資料」タブ：選んだ資料が Markdown なら、中身を読んでその場に出す
        const cur = pickDoc(docs, url.searchParams.get('doc') ?? '');
        opts.tab = 'docs';
        opts.doc = cur?.name;
        if (cur?.name.toLowerCase().endsWith('.md')) {
          const file = await resolveDocFile(project, [cur.name]);
          if (file) opts.mdText = (await readFile(file)).toString('utf8');
        }
      }
      return send(
        res,
        200,
        projectPage(project, docs, { project: project.id, from: current }, liveView(req), opts),
      );
    }
    m = /^\/p\/([^/]+)\/docs\/(.+)$/.exec(req.url.split('?')[0]);
    if (m) return handleDoc(res, repoDir, m[1], m[2], current);

    return notFound(res);
  }

  // 概要の画面の追加の材料：「アプリを開く」リンク（見ているホスト名＋番号）と「作る種類」の札
  async function overviewOpts(req, project) {
    const opts = { kind: await kindState(project) };
    const appHost = hostNameOf(req.headers.host);
    if (appHost && project.app && tasks.appRunning(project.id)) {
      opts.appUrl = `http://${appHost}:${project.app.port}/`;
    }
    return opts;
  }

  // 「作る種類」の札の材料。ポータルは対象外（null）。lock：変えられない理由（作業が進んでいる／src ができている）
  async function kindState(project) {
    if (project.id === PORTAL_ID) return null;
    await tasks.ready();
    let lock = '';
    if (tasks.activeTask()?.project === project.id) lock = 'task';
    else if (
      await stat(path.join(project.dir, 'src')).then(
        () => true,
        () => false,
      )
    )
      lock = 'src';
    return { value: project.kind ?? null, lock };
  }

  // PM 相談の画面（作る種類の札つき）
  async function pmView(args) {
    return pmPage({ ...args, kind: await kindState(args.project) });
  }

  // 依頼・まとめて作るの前に、作る種類が Web アプリに決まっているかを確かめる（決まっていれば空）
  async function kindBlock(id) {
    return id === PORTAL_ID ? '' : kindRefusal(await readKindOf(repoDir, id));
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
      await sessions.ready();
      const sid = sessions.create(authMark(auth));
      await sessions.saved();
      return redirect(res, '/', { 'Set-Cookie': cookie(sid, SESSION_MS / 1000) });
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

  // 済んだ（反映した・失敗・やめた）作業の番号。その依頼の札は出さない
  function doneTaskIds(chat) {
    const ids = new Set();
    for (const m of chat.messages) {
      if (m.kind === 'request' && m.taskId && FINISHED.has(tasks.get(m.taskId)?.state)) {
        ids.add(m.taskId);
      }
    }
    return ids;
  }
  function withDone(chat) {
    return { ...chat, doneTaskIds: doneTaskIds(chat) };
  }

  async function handlePm(req, res, method, name, action, url) {
    const project = await getProject(repoDir, name);
    if (!project) return notFound(res);
    const id = project.id;
    const embed = isEmbed(url);

    if (action === 'status' && method !== 'POST') {
      const chat = await loadChat(dataDir, id);
      const from = cleanFrom(url.searchParams.get('from'));
      await tasks.refresh(); // 反映中なら、history.log から結果を読む
      const task = taskView(req, id);
      const { activeHtml, doneHtml } = taskPlacement(task, { from, embed });
      return send(
        res,
        200,
        JSON.stringify({
          ...pm.status(id),
          messages: chat.messages,
          chatHtml: chatHtml(chat.messages, {
            base: pmBase(id),
            from,
            project: id,
            doneTaskIds: doneTaskIds(chat),
            embed,
          }),
          task,
          taskHtml: activeHtml,
          doneHtml,
          kindHtml: kindCardHtml(project, await kindState(project), {
            back: 'pm',
            from,
            embed,
          }),
        }),
        { 'Content-Type': 'application/json; charset=utf-8' },
      );
    }
    if (!action && method !== 'POST') {
      const from = cleanFrom(url.searchParams.get('from'));
      const chat = await loadChat(dataDir, id);
      await tasks.refresh();
      return send(
        res,
        200,
        await pmView({
          project,
          chat: withDone(chat),
          status: pm.status(id),
          from,
          task: taskView(req, id),
          embed,
        }),
      );
    }
    if (method !== 'POST' || (action && action !== 'cancel')) return notFound(res);
    // 画像つきの送信（画面の script が fetch で送る）。返事は JSON
    if (!action && /^multipart\/form-data/i.test(req.headers['content-type'] ?? '')) {
      return handlePmUpload(req, res, id);
    }

    let form;
    try {
      form = await readForm(req, MAX_PM_BODY);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const from = cleanFrom(form.get('from'));
    const back = pmLink(id, from, embed);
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
        await pmView({
          project,
          chat: withDone(await loadChat(dataDir, id)),
          status: pm.status(id),
          from,
          notice,
          draft: text,
          embed,
        }),
      );
    if (text.length > MAX_PM_TEXT) {
      return page(400, `長すぎます（${MAX_PM_TEXT} 文字までです）。分けて送ってください`);
    }
    const result = await pm.start(id, text, from);
    if (result.busy) return page(409, '前の返事を待っています。終わってから送ってください');
    return redirect(res, back);
  }

  async function handlePmUpload(req, res, id) {
    const reply = (status, body) => send(res, status, JSON.stringify(body), JSON_TYPE);
    let parsed = null;
    try {
      parsed = parseMultipart(await readBody(req, MAX_UPLOAD_BODY), req.headers['content-type']);
    } catch {
      return reply(413, {
        ok: false,
        error: '送る量が多すぎます（画像は 1 枚 5MB・4 枚までです）',
      });
    }
    if (!parsed) return reply(400, { ok: false, error: '送る形が正しくありません' });
    const text = (parsed.fields.get('text') ?? '').trim();
    const from = cleanFrom(parsed.fields.get('from'));
    const checked = checkImages(parsed.files);
    if (!checked.ok) return reply(400, { ok: false, error: checked.error });
    if (!text && checked.images.length === 0) return reply(200, { ok: true });
    if (text.length > MAX_PM_TEXT) {
      return reply(400, {
        ok: false,
        error: `長すぎます（${MAX_PM_TEXT} 文字までです）。分けて送ってください`,
      });
    }
    const busy = { ok: false, error: '前の返事を待っています。終わってから送ってください' };
    if (pm.status(id).running) return reply(409, busy);
    const names = await saveImages(dataDir, id, checked.images, now());
    const result = await pm.start(id, text, from, names);
    if (result.busy) return reply(409, busy);
    return reply(200, { ok: true });
  }

  // 相談で送られた画像を見せる。ログイン済みのときだけ（上で確かめ済み）。決まった形の名前だけ
  async function handleUpload(res, id, name) {
    const file = await resolveUpload(dataDir, id, name);
    if (!file) return notFound(res);
    const type = IMAGE_TYPES[path.extname(file).slice(1)];
    return send(res, 200, await readFile(file), { 'Content-Type': type });
  }

  // 右の区画に入れる埋め込みの形か（?embed=1）。POST の行き先にも付けてあり、送ったあとも同じ形で返す
  const isEmbed = (url) => url.searchParams.get('embed') === '1';

  const pmBase = (id) => `/projects/${encodeURIComponent(id)}/pm`;

  // 画面に出す作業の形（試作の URL は、見ているページの Host から作る）
  function taskView(req, project) {
    const t = tasks.forProject(project);
    return t ? tasks.view(t, req.headers.host ?? '') : null;
  }

  // 一覧に小さく出す、いま動いている作業
  function liveView(req) {
    const t = tasks.activeTask();
    return t ? tasks.view(t, req.headers.host ?? '') : null;
  }

  // 「直す担当に頼む」：会話の依頼の項目から、作業を 1 つ作る
  async function handleRequest(req, res, method, name, url) {
    const embed = isEmbed(url);
    if (method !== 'POST') return notFound(res);
    const project = await getProject(repoDir, name);
    if (!project) return notFound(res);
    const id = project.id;
    let form;
    try {
      form = await readForm(req, MAX_PM_BODY);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const from = cleanFrom(form.get('from'));
    const back = pmLink(id, from, embed);
    const refuse = async (status, notice) =>
      send(
        res,
        status,
        await pmView({
          project,
          chat: withDone(await loadChat(dataDir, id)),
          status: pm.status(id),
          from,
          notice,
          task: taskView(req, id),
          embed,
        }),
      );
    if (pm.status(id).running)
      return refuse(409, 'PM の返事を待っています。終わってから押してください');
    const chat = await loadChat(dataDir, id);
    const item = chat.messages[Number(form.get('index'))];
    if (!item || item.kind !== 'request' || item.taskId || item.wishId || item.rejectedAt) {
      return refuse(400, 'この依頼は、もう頼んだか、要望に足したか、見つかりません');
    }
    const blocked = await kindBlock(id);
    if (blocked) return refuse(409, blocked);
    const result = await tasks.create({
      project: id,
      instruction: String(item.text).slice(0, MAX_REQUEST_TEXT),
    });
    if (result.busy) {
      return refuse(
        409,
        `いま作業（${result.task.id}・${STATES[result.task.state]}）が進んでいます。終わるか、やめてから頼んでください`,
      );
    }
    item.taskId = result.task.id;
    await saveChat(dataDir, id, chat);
    return redirect(res, back);
  }

  // 試し実行の結果を、持ち主の発言として相談の会話に入れて PM に送る（今の送信と同じ扱い）
  async function sendTryResult(id, taskId, from) {
    const text = tasks.tryReport(taskId);
    if (!text) return { ok: false, error: '送れる試し実行の結果がありません' };
    const r = await pm.start(id, text, from);
    if (r.busy) return { ok: false, error: 'PM の返事を待っています。終わってから押してください' };
    return { ok: true };
  }

  // 「本番に反映」「やめる」「実行」「PM に送信」
  async function handleTask(req, res, method, name, taskId, action, url) {
    const embed = isEmbed(url);
    if (method !== 'POST') return notFound(res);
    const project = await getProject(repoDir, name);
    if (!project) return notFound(res);
    const id = project.id;
    await tasks.ready();
    const task = tasks.get(taskId);
    if (!task || task.project !== id) return notFound(res);
    let form;
    try {
      form = await readForm(req, MAX_PM_BODY);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const from = cleanFrom(form.get('from'));
    let result;
    if (action === 'reflect') result = await tasks.reflect(taskId);
    else if (action === 'try') result = await tasks.runTry(taskId, form.getAll('image'));
    else if (action === 'try-send') result = await sendTryResult(id, taskId, from);
    else result = await tasks.cancel(taskId);
    // 要望の画面から押したときは、要望の画面に戻る（右の区画の中から押したときは、その区画のまま）
    if (!embed && from === wishesLink(id)) {
      if (result.ok) return redirect(res, from);
      return send(res, 409, await wishesView(req, project, { notice: result.error }));
    }
    if (!result.ok) {
      return send(
        res,
        409,
        await pmView({
          project,
          chat: withDone(await loadChat(dataDir, id)),
          status: pm.status(id),
          from,
          notice: result.error,
          task: taskView(req, id),
          embed,
        }),
      );
    }
    return redirect(res, pmLink(id, from, embed));
  }

  // 要望の画面の材料
  async function wishesData(req, project) {
    const id = project.id;
    await tasks.refresh();
    const host = req.headers.host ?? '';
    const live = taskView(req, id);
    return {
      project,
      wishes: await loadWishes(dataDir, id),
      task: live?.active ? live : null,
      records: tasks.finishedFor(id).map((t) => tasks.view(t, host)),
    };
  }

  // 要望の画面の HTML
  async function wishesView(req, project, { notice = '', draft = '' } = {}) {
    return wishesPage({ ...(await wishesData(req, project)), notice, draft });
  }

  // 要望の画面：足す・まとめて作る・消す。どのプロジェクトでも、ためる・消す・見るはできる
  async function handleWishes(req, res, method, name, action) {
    const project = await getProject(repoDir, name);
    if (!project) return notFound(res);
    const id = project.id;
    if (!action) {
      if (method === 'POST') return notFound(res);
      return send(res, 200, await wishesView(req, project));
    }
    if (action === 'status') {
      if (method === 'POST') return notFound(res);
      const data = await wishesData(req, project);
      return send(res, 200, JSON.stringify({ ...wishesParts(data), task: data.task }), {
        'Content-Type': 'application/json; charset=utf-8',
      });
    }
    if (method !== 'POST') return notFound(res);
    let form;
    try {
      form = await readForm(req, MAX_PM_BODY);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const back = wishesLink(id);
    const refuse = async (status, notice, draft = '') =>
      send(res, status, await wishesView(req, project, { notice, draft }));

    if (action === 'add') {
      const text = form.get('text') ?? '';
      const r = await addWish(dataDir, id, { text, source: 'direct', now: now() });
      return r.ok ? redirect(res, back) : refuse(400, r.error, text);
    }
    if (action === 'delete') {
      await removeWish(dataDir, id, form.get('del') ?? '');
      return redirect(res, back);
    }
    // まとめて作る
    const picked = await pickSaved(dataDir, id, form.getAll('id'));
    if (!picked.length) return refuse(400, '作りたい要望を選んでください');
    const blocked = await kindBlock(id);
    if (blocked) return refuse(409, blocked);
    const result = await tasks.create({ project: id, instruction: buildBatchInstruction(picked) });
    if (result.busy) {
      return refuse(
        409,
        `いま作業（${result.task.id}・${STATES[result.task.state]}）が進んでいます。終わるか、やめてから作ってください`,
      );
    }
    await markMaking(
      dataDir,
      id,
      picked.map((w) => w.id),
      result.task.id,
    );
    await applyTaskState(dataDir, result.task, now()); // 印を付ける前に進んだ分を合わせる
    return redirect(res, back);
  }

  // 相談の「要望に足す」：会話の要望の項目を、要望に足す
  async function handleChatWish(req, res, method, name, url) {
    const embed = isEmbed(url);
    if (method !== 'POST') return notFound(res);
    const project = await getProject(repoDir, name);
    if (!project) return notFound(res);
    const id = project.id;
    let form;
    try {
      form = await readForm(req, MAX_PM_BODY);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const from = cleanFrom(form.get('from'));
    const chat = await loadChat(dataDir, id);
    const item = chat.messages[Number(form.get('index'))];
    if (
      !item ||
      (item.kind !== 'wish' && item.kind !== 'request') ||
      item.wishId ||
      item.taskId ||
      item.rejectedAt
    ) {
      return send(
        res,
        400,
        await pmView({
          project,
          chat: withDone(chat),
          status: pm.status(id),
          from,
          notice: 'この札は、もう足してあるか、頼んであるか、見つかりません',
          task: taskView(req, id),
          embed,
        }),
      );
    }
    const added = await addWish(dataDir, id, { text: item.text, source: 'pm', now: now() });
    item.wishId = added.wish.id;
    await saveChat(dataDir, id, chat);
    return redirect(res, pmLink(id, from, embed));
  }

  // 依頼の札の「却下」：頼まず、要望にも足さず、札に印を付けて出さなくする
  async function handleChatReject(req, res, method, name, url) {
    const embed = isEmbed(url);
    if (method !== 'POST') return notFound(res);
    const project = await getProject(repoDir, name);
    if (!project) return notFound(res);
    const id = project.id;
    let form;
    try {
      form = await readForm(req, MAX_PM_BODY);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const from = cleanFrom(form.get('from'));
    const chat = await loadChat(dataDir, id);
    const item = chat.messages[Number(form.get('index'))];
    if (!item || item.kind !== 'request' || item.wishId || item.taskId || item.rejectedAt) {
      return send(
        res,
        400,
        await pmView({
          project,
          chat: withDone(chat),
          status: pm.status(id),
          from,
          notice: 'この札は、もう頼んだか、足したか、却下したか、見つかりません',
          task: taskView(req, id),
          embed,
        }),
      );
    }
    item.rejectedAt = new Date(now()).toISOString();
    await saveChat(dataDir, id, chat);
    return redirect(res, pmLink(id, from, embed));
  }

  // 作る種類を決める：確かめる → project.json だけを commit（と push）→ 来た画面へ戻る
  async function handleKind(req, res, method, name, url) {
    if (method !== 'POST') return notFound(res);
    const project = await getProject(repoDir, name);
    if (!project) return notFound(res);
    const id = project.id;
    const embed = isEmbed(url);
    let form;
    try {
      form = await readForm(req, MAX_PM_BODY);
    } catch {
      return send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const back = form.get('back') === 'pm' ? 'pm' : 'project';
    const from = back === 'pm' ? cleanFrom(form.get('from')) : '';
    const to = back === 'pm' ? pmLink(id, from, embed) : `/projects/${encodeURIComponent(id)}`;
    const refuse = async (status, notice) => {
      if (back === 'pm') {
        return send(
          res,
          status,
          await pmView({
            project,
            chat: withDone(await loadChat(dataDir, id)),
            status: pm.status(id),
            from,
            notice,
            task: taskView(req, id),
            embed,
          }),
        );
      }
      const docs = await listDocs(project);
      const opts = { ...(await overviewOpts(req, project)), notice };
      const ask = { project: id, from: to };
      return send(res, status, projectPage(project, docs, ask, liveView(req), opts));
    };
    const kind = form.get('kind') ?? '';
    if (!Object.hasOwn(KIND_LABELS, kind)) return refuse(400, '作る種類が正しくありません');
    if (id === PORTAL_ID) return refuse(400, 'ポータルには、作る種類はありません');
    await tasks.ready();
    if (tasks.activeTask()?.project === id) {
      return refuse(409, '作業が進んでいる間は、作る種類を変えられません');
    }
    if (pm.status(id).running) {
      return refuse(409, 'PM が返事を書いている間は、作る種類を変えられません');
    }
    const result = await setProjectKind({ repoDir, id, kind, push: pm.push });
    if (!result.ok) return refuse(409, result.error);
    if (result.changed) {
      // 会話にお知らせを残し、次に PM を呼ぶときに一度だけ伝える印を付ける
      const chat = await loadChat(dataDir, id);
      const text =
        kind === 'web'
          ? `作る種類が ${KIND_LABELS.web}に決まりました。依頼の札を出せます`
          : `作る種類が${KIND_LABELS[kind]}に決まりました（作る機能は準備中です）`;
      chat.messages.push({ role: 'pm', kind: 'note', text, at: new Date(now()).toISOString() });
      chat.pendingKind = kind;
      await saveChat(dataDir, id, chat);
    }
    if (result.pushError) console.error(`push に失敗しました（${id}）：${result.pushError}`);
    return redirect(res, to);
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

  async function handleDoc(res, repo, name, rest, from) {
    const project = await getProject(repo, name);
    if (!project) return notFound(res);
    const file = await resolveDocFile(project, rest.split('/'));
    if (!file) return notFound(res);
    const ext = path.extname(file).toLowerCase();
    const type = TYPES[ext];
    if (!type) return notFound(res);
    const data = await readFile(file);
    if (ext === '.md') {
      return send(
        res,
        200,
        markdownPage(project, path.basename(file), data.toString('utf8'), {
          project: project.id,
          from,
        }),
      );
    }
    return send(res, 200, data, { 'Content-Type': type });
  }

  // 起動したら、途中で止まった作業の片付けと、反映中の結果の確認をする
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) {
        send(res, 500, 'Internal Server Error', { 'Content-Type': 'text/plain; charset=utf-8' });
      } else res.end();
    });
  });
  server.on('listening', () => {
    // 試作のアプリが、動いているポータルにログインを確かめに行けるように、実際の番号を渡す
    tasks.setPortal({ port: server.address().port, cookie: COOKIE });
    tasks.refresh().catch((err) => console.error(err));
  });
  server.on('close', () => usage.close()); // 動いている使用率の確認を止める
  server.on('close', () => tasks.close()); // 反映中の見回りのタイマーを止める
  return server;
}

const FINISHED = new Set(['done', 'failed', 'cancelled']);

function lockMessage(sec) {
  return `${LOCK_MS / 1000} 秒お待ちください（続けて間違えたためです。あと ${sec} 秒）`;
}
