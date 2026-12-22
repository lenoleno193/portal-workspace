// 直す担当への作業：作業場所を作る → 直す → 確かめる → 試作で見せる → 本番に反映する
// 同時に動かす作業は、同じプロジェクトでは 1 つ・全体で PORTAL_MAX_TASKS（既定 2）まで。保存先は PORTAL_DATA_DIR/tasks/<id>.json
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setInterval, clearInterval } from 'node:timers';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { cp, copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { git, inGitQueue } from './writeback.js';
import { runCommand, resolveCommand } from './proc.js';
import { defaultClaudeBin, parseOutput, pathRule } from './pm.js';
import { writeJson } from './store.js';
import { allocateAppPort, readKindOf, kindOf, kindRefusal } from './projects.js';
import { UPLOAD_NAME_RE, MAX_IMAGES, resolveUpload, uploadDir } from './uploads.js';
import { fixTarget, releasesDirFor, stripSecrets, agentSystem, agentRules } from './target.js';

export const STATES = {
  preparing: '準備中',
  fixing: '直している',
  checking: '確かめている',
  trial: '試作で確認待ち',
  queued: '反映の順番待ち',
  releasing: '反映中',
  done: '反映した',
  failed: '失敗',
  cancelled: 'やめた',
};
const ACTIVE = new Set(['preparing', 'fixing', 'checking', 'trial', 'queued', 'releasing']);
const BEFORE_TRIAL = new Set(['preparing', 'fixing', 'checking']);

export const AGENT_TIMEOUT_MS = 20 * 60 * 1000;
export const STEP_TIMEOUT_MS = 5 * 60 * 1000;
export const RELEASE_WAIT_MS = 5 * 60 * 1000;
export const RELEASE_POLL_MS = 5 * 1000; // 反映中の間、結果を見に行く間隔
const HEALTH_WAIT_MS = 20 * 1000;
const SEED_TIMEOUT_MS = 60 * 1000;
export const TRY_TIMEOUT_MS = 5 * 60 * 1000;
const TRY_OUTPUT_MAX = 8000;
const TRY_IMAGE_LIST_MAX = 20;
const TRY_ENDS = { ok: '成功', failed: '失敗', timeout: '時間切れ' };
const SHOW_FINISHED_MS = 24 * 60 * 60 * 1000;
const MAX_LOG = 200;
const DEFAULT_MAX_TASKS = 2;
const DEFAULT_TRIAL_PORTS = '8801-8804';
const TEMPLATE_REL = path.join('portal', 'template', 'web');

export const DEFAULT_RELEASE_CMD =
  'sudo systemd-run --quiet --collect --unit=portal-release-{id} --uid=lenon ' +
  '--setenv=HOME=/home/lenon {repo}/portal/deploy/release.sh';

export const AGENT_SYSTEM = agentSystem(fixTarget('portal'));

// 書き込みの許可は作業場所の絶対の場所で渡す（直す担当が cd しても範囲がずれないように）
export const agentTools = (workDir, target = fixTarget('portal')) => [
  'Read',
  'Glob',
  'Grep',
  pathRule('Edit', workDir, target.srcRel),
  pathRule('Write', workDir, target.srcRel),
  'Bash(npm test:*)',
  'Bash(npm run lint:*)',
  'Bash(npx prettier:*)',
];

// フォルダの中の全ファイルの印（相対の場所 → 中身のハッシュ）。ひな形を写した直後と比べる用
// node_modules は、あとから npm ci で入るので数えない
async function snapshotDir(dir, rel = '') {
  const out = new Map();
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      for (const [k, v] of await snapshotDir(dir, r)) out.set(k, v);
    } else {
      const data = await readFile(path.join(dir, r)).catch(() => Buffer.alloc(0));
      out.set(r, createHash('sha1').update(data).digest('hex'));
    }
  }
  return out;
}

// 予想した失敗（画面にそのまま出せる文を持つ）
class Failure extends Error {}

// claude の出力（JSON）から、許可が下りなかった操作の対象を取り出す
export function deniedPaths(stdout) {
  try {
    const list = JSON.parse(stdout)?.permission_denials;
    if (!Array.isArray(list)) return [];
    return list.map((d) => {
      const i = d?.tool_input ?? {};
      return `${d?.tool_name ?? '?'} ${i.file_path ?? i.command ?? ''}`.trim().slice(0, 120);
    });
  } catch {
    return [];
  }
}

const tailOf = (s, n) => (s.length > n ? s.slice(-n) : s);
const firstLine = (s) =>
  String(s)
    .split('\n')
    .find((l) => l.trim())
    ?.trim() ?? '';
const pad = (n) => String(n).padStart(2, '0');

// "a b \"c d\"" のような文字列を、引数の並びに分ける
export function splitCommand(text) {
  return [...text.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

function httpGet(port, urlPath) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: 1500 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
}

// Host ヘッダーから番号を除いたホスト名。形が正しくなければ空
export function hostNameOf(host) {
  const m = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/.exec(String(host ?? ''));
  return m ? m[1] : '';
}

// "8801-8804" や "8801,8805" のような指定を、番号の並びにする。読めなければ空
export function parsePorts(text) {
  const out = [];
  for (const part of String(text ?? '').split(',')) {
    const m = /^\s*(\d{1,5})(?:\s*-\s*(\d{1,5}))?\s*$/.exec(part);
    if (!m) return [];
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    if (from < 1 || to > 65535 || to < from || to - from > 100) return [];
    for (let n = from; n <= to; n++) if (!out.includes(n)) out.push(n);
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class TaskManager {
  constructor(o = {}) {
    const e = process.env;
    this.repoDir = o.repoDir;
    this.dataDir = o.dataDir;
    this.workDir = o.workDir ?? e.PORTAL_WORK_DIR ?? path.join(os.homedir(), 'portal-work');
    this.claudeBin = o.claudeBin ?? e.CLAUDE_BIN ?? defaultClaudeBin;
    this.npmBin = o.npmBin ?? e.PORTAL_NPM ?? (process.platform === 'win32' ? 'npm.cmd' : 'npm');
    this.push = o.push ?? e.PORTAL_GIT_PUSH !== '0';
    this.env = o.env ?? process.env;
    const ports = parsePorts(o.trialPorts ?? e.PORTAL_TRIAL_PORTS);
    this.trialPorts = o.trialPort
      ? [o.trialPort]
      : ports.length
        ? ports
        : parsePorts(DEFAULT_TRIAL_PORTS);
    this.maxTasks = o.maxTasks ?? (Number(e.PORTAL_MAX_TASKS) || DEFAULT_MAX_TASKS);
    this.releaseCmd = o.releaseCmd ?? e.PORTAL_RELEASE_CMD ?? DEFAULT_RELEASE_CMD;
    this.releasesDir =
      o.releasesDir ?? e.PORTAL_RELEASES ?? path.join(os.homedir(), 'portal-releases');
    this.appReleasesDir =
      o.appReleasesDir ?? e.PORTAL_APP_RELEASES ?? path.join(os.homedir(), 'app-releases');
    // 試作のアプリがログインを確かめに行く、いま動いているポータルの番号と印の名前
    const portalPort = o.portalPort ?? (Number(e.PORT) || 8800);
    this.portal = { port: portalPort, cookie: o.portalCookie ?? `portal_sid_${portalPort}` };
    this.now = o.now ?? Date.now;
    this.onState = o.onState ?? null; // 状態が変わったときに呼ぶ（要望の状態を合わせる用）
    this.agentTimeoutMs = o.agentTimeoutMs ?? AGENT_TIMEOUT_MS;
    this.stepTimeoutMs = o.stepTimeoutMs ?? STEP_TIMEOUT_MS;
    this.releaseWaitMs = o.releaseWaitMs ?? RELEASE_WAIT_MS;
    this.healthWaitMs = o.healthWaitMs ?? HEALTH_WAIT_MS;
    this.pollMs = o.pollMs ?? RELEASE_POLL_MS;
    this.tryTimeoutMs = o.tryTimeoutMs ?? TRY_TIMEOUT_MS;
    this.tasks = new Map(); // id → 作業
    this.controls = new Map(); // id → { child, cancelled, timedOut }（動いている最中だけ）
    this.runs = new Map(); // id → 動いている処理（テストで待つ用）
    this.trials = new Map(); // 作業の id → { id, port, child, stopping, tail }
    this.takenPorts = new Set(); // 作業に割り当て中の試作の番号
    this.releaseQueue = []; // 反映の順番待ちの作業の id
    this.tryRun = null; // 試し実行：全体で 1 つ。{ id, control, done }
    this.resolving = new Set();
    this.reflecting = new Set(); // 反映の処理の途中の作業
    this.readyPromise = null;
    this.watcher = null; // 反映中の見回りのタイマー
    this.closed = false;
  }

  // 保存済みの作業を読み、途中で止まったものを片付ける（初めの 1 回だけ）
  ready() {
    this.readyPromise ??= this.#init();
    return this.readyPromise;
  }

  async #init() {
    let names = [];
    try {
      names = await readdir(path.join(this.dataDir, 'tasks'));
    } catch {
      // まだ 1 つも無い
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const t = JSON.parse(await readFile(path.join(this.dataDir, 'tasks', name), 'utf8'));
        if (t && typeof t.id === 'string' && STATES[t.state]) this.tasks.set(t.id, t);
      } catch {
        // 壊れたファイルは飛ばす
      }
    }
    // 反映中でないものを先に失敗にする（反映中の結果が出たとき、順番待ちを動かさないため）
    for (const t of this.tasks.values()) {
      if (ACTIVE.has(t.state) && t.state !== 'releasing') {
        await this.#end(
          t,
          'failed',
          'ポータルが再起動したため、作業を中断しました。もう一度頼んでください',
        );
      }
    }
    for (const t of this.tasks.values()) {
      if (t.state === 'releasing') await this.#resolveReleasing(t);
    }
    this.#watch();
  }

  #file(id) {
    return path.join(this.dataDir, 'tasks', `${id}.json`);
  }

  #save(task) {
    return writeJson(this.#file(task.id), task);
  }

  async #log(task, text) {
    const d = new Date(this.now());
    task.log.push(`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${text}`);
    if (task.log.length > MAX_LOG) task.log.splice(0, task.log.length - MAX_LOG);
    task.updatedAt = this.now();
    await this.#save(task);
  }

  async #setState(task, state) {
    task.state = state;
    task.updatedAt = this.now();
    await this.#save(task);
    await this.#notify(task);
  }

  async #notify(task) {
    try {
      await this.onState?.(task);
    } catch (err) {
      console.error(err);
    }
  }

  activeTasks() {
    return [...this.tasks.values()].filter((t) => ACTIVE.has(t.state));
  }

  activeTask() {
    return this.activeTasks()[0] ?? null;
  }

  // そのプロジェクトで動いている作業
  activeFor(project) {
    return this.activeTasks().find((t) => t.project === project) ?? null;
  }

  get(id) {
    return this.tasks.get(id) ?? null;
  }

  // 実際に待ち受けている番号が決まったら知らせる（試作のアプリへ渡す）
  setPortal({ port, cookie }) {
    this.portal = { port, cookie: cookie ?? `portal_sid_${port}` };
  }

  // アプリの動いている版（~/app-releases/<id>/current）があるか。id は呼ぶ側で確かめたもの
  appRunning(id) {
    return existsSync(path.join(this.appReleasesDir, id, 'current'));
  }

  // 対象のプロジェクトの、npm・試作に渡す環境（アプリは合言葉を除く）
  #stepEnv(target) {
    return target.isApp ? stripSecrets(this.env) : this.env;
  }

  #releasesFor(target) {
    return releasesDirFor(target, this);
  }

  // 試作の「実行」の欄の材料。try があるアプリの試作で確認待ちのときだけ
  #tryView(task) {
    if (task.state !== 'trial' || !task.hasTry) return null;
    let images = [];
    try {
      images = readdirSync(uploadDir(this.dataDir, task.project))
        .filter((n) => UPLOAD_NAME_RE.test(n))
        .sort()
        .slice(-TRY_IMAGE_LIST_MAX);
    } catch {
      // 画像の置き場がまだ無い
    }
    return {
      images,
      running: this.tryRun?.id === task.id,
      busy: Boolean(this.tryRun),
      result: task.tryResult ?? null,
    };
  }

  // src/package.json の scripts に try があるか
  #hasTry(task, target) {
    try {
      const file = path.join(task.workDir, target.srcRel, 'package.json');
      return typeof JSON.parse(readFileSync(file, 'utf8'))?.scripts?.try === 'string';
    } catch {
      return false;
    }
  }

  // 試し実行：作業場所の src で `npm run try -- <画像の場所…>` を動かす。すぐ戻り、裏で動く
  // 画像は決まった形の名前だけ。引数の配列で渡し、シェルは通さない。戻り値：{ ok: true } か { ok: false, error }
  async runTry(id, names = []) {
    await this.ready();
    const task = this.tasks.get(id);
    if (!task) return { ok: false, error: '作業が見つかりません' };
    if (task.state !== 'trial' || !task.hasTry) {
      return { ok: false, error: '試作で確認待ちで、try のある作業だけ実行できます' };
    }
    if (this.tryRun) {
      return { ok: false, error: 'ほかの試し実行が動いています。終わってから押してください' };
    }
    const list = [...new Set(names)];
    if (list.length > MAX_IMAGES) return { ok: false, error: `画像は ${MAX_IMAGES} 枚までです` };
    if (!list.every((n) => UPLOAD_NAME_RE.test(n))) {
      return { ok: false, error: '画像の名前が正しくありません' };
    }
    const run = { id, control: { child: null, cancelled: false, timedOut: false }, done: null };
    this.tryRun = run; // await の前に押さえて、同時の 2 つ目を防ぐ
    try {
      const paths = [];
      for (const n of list) {
        const file = await resolveUpload(this.dataDir, task.project, n);
        if (!file) {
          this.tryRun = null;
          return { ok: false, error: '選んだ画像が見つかりません' };
        }
        paths.push(file);
      }
      run.done = this.#runTry(task, run, paths);
    } catch (err) {
      this.tryRun = null;
      throw err;
    }
    return { ok: true };
  }

  async #runTry(task, run, paths) {
    const target = fixTarget(task.project);
    const started = this.now();
    try {
      // 試作と同じ試作用の置き場。本物のデータの置き場・ポータルの秘密は渡さない（HOME と PATH は渡す）
      const env = Object.fromEntries(
        Object.entries(stripSecrets(this.env)).filter(([k]) => !k.startsWith('PORTAL_')),
      );
      env.APP_DATA_DIR = path.join(this.workDir, `${task.id}-data`);
      await mkdir(env.APP_DATA_DIR, { recursive: true, mode: 0o700 });
      const out = await runCommand(this.npmBin, ['run', 'try', '--', ...paths], {
        cwd: path.join(task.workDir, target.srcRel),
        env,
        timeoutMs: this.tryTimeoutMs,
        control: run.control,
      });
      const end = run.control.timedOut ? 'timeout' : out.code === 0 ? 'ok' : 'failed';
      const output = tailOf(`${out.stdout}${out.stderr}`, TRY_OUTPUT_MAX);
      const sec = Math.max(0, Math.round((this.now() - started) / 1000));
      task.tryResult = { end, label: TRY_ENDS[end], output, sec, images: paths.length };
      await this.#log(
        task,
        `試し実行をしました（画像 ${paths.length} 枚）：${TRY_ENDS[end]}、${sec} 秒`,
      );
    } catch (err) {
      console.error(err);
    } finally {
      this.tryRun = null;
    }
  }

  // 試し実行が終わるまで待つ（テスト用）
  async waitTry() {
    await this.tryRun?.done;
  }

  // 「PM に送信」で会話に入れる文。結果が無ければ null
  tryReport(id) {
    const r = this.tasks.get(id)?.tryResult;
    if (!r) return null;
    return `試し実行の結果（作業 ${id}、画像 ${r.images} 枚）\n終わり方：${r.label}（${r.sec} 秒）\n\n${r.output}`;
  }

  #stopTry(id) {
    if (this.tryRun?.id !== id) return;
    this.tryRun.control.cancelled = true;
    this.tryRun.control.child?.kill();
  }

  // 画面に出す作業：動いているもの、なければ最近終わったもの
  forProject(project) {
    const own = [...this.tasks.values()].filter((t) => t.project === project);
    const live = own.find((t) => ACTIVE.has(t.state));
    if (live) return live;
    const last = own.sort((a, b) => b.createdAt - a.createdAt)[0];
    return last && this.now() - (last.finishedAt ?? last.createdAt) < SHOW_FINISHED_MS
      ? last
      : null;
  }

  // そのプロジェクトの終わった作業（新しい順）
  finishedFor(project) {
    return [...this.tasks.values()]
      .filter((t) => t.project === project && !ACTIVE.has(t.state))
      .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt));
  }

  // 画面に渡す形。host は見ているページの Host（試作の URL に使う）
  view(task, host = '') {
    const active = ACTIVE.has(task.state);
    const end = active ? this.now() : (task.finishedAt ?? task.updatedAt);
    const hostName = hostNameOf(host);
    const trialUp = task.state === 'trial' && this.trials.has(task.id);
    return {
      id: task.id,
      project: task.project,
      instruction: task.instruction,
      state: task.state,
      label: STATES[task.state],
      active,
      elapsedSec: Math.max(0, Math.floor((end - task.createdAt) / 1000)),
      log: task.log.slice(-5),
      trialUrl: trialUp && hostName ? `http://${hostName}:${task.trialPort}/` : null,
      appUrl:
        task.state === 'done' && task.appPort && hostName
          ? `http://${hostName}:${task.appPort}/`
          : null,
      result: task.result ?? '',
      summary: task.summary ?? '',
      finishedAt: task.finishedAt ?? null,
      finishedAgoSec: active
        ? null
        : Math.max(0, Math.floor((this.now() - (task.finishedAt ?? task.updatedAt)) / 1000)),
      try: this.#tryView(task),
      canReflect: task.state === 'trial',
      canCancel: active && task.state !== 'releasing',
    };
  }

  // 終わるまで待つ（テスト用）
  async wait(id) {
    await this.runs.get(id);
  }

  // 作業を 1 つ作って、裏で始める。すぐ戻る。断るときは { busy: true, task, message }
  async create({ project, instruction }) {
    await this.ready();
    const target = fixTarget(project); // 名前が正しくなければ、ここで例外
    if (target.isApp) {
      // 念のため：種類が Web アプリに決まっていないアプリは作らない（画面側でも先に断る）
      const refusal = kindRefusal(await readKindOf(this.repoDir, project));
      if (refusal) throw new Error(refusal);
    }
    const own = this.activeFor(project);
    if (own) {
      return { busy: true, task: own, message: 'このプロジェクトでは、作業が動いています' };
    }
    const all = this.activeTasks();
    if (all.length >= this.maxTasks) {
      return {
        busy: true,
        task: all[0],
        message: `同時に動かせる作業は ${this.maxTasks} つまでです。終わってから頼むか、要望に足してください`,
      };
    }
    const d = new Date(this.now());
    const id =
      `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
      `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-` +
      Math.random().toString(16).slice(2, 6);
    const task = {
      id,
      project,
      instruction,
      state: 'preparing',
      branch: `task/${id}`,
      workDir: path.join(this.workDir, id),
      log: [],
      createdAt: this.now(),
      updatedAt: this.now(),
      finishedAt: null,
      sessionId: null,
      commit: null,
      releaseSha: null,
      releaseStartedAt: null,
      trialPort: null,
      appPort: null,
      hasTry: false,
      tryResult: null,
      summary: '',
      result: '',
    };
    this.tasks.set(id, task); // await の前に押さえて、同時の 2 つ目を防ぐ
    const control = { child: null, cancelled: false, timedOut: false };
    this.controls.set(id, control);
    try {
      await this.#log(task, '作業を始めます');
    } catch (err) {
      this.tasks.delete(id);
      this.controls.delete(id);
      throw err;
    }
    this.runs.set(
      id,
      this.#run(task, control).finally(() => this.controls.delete(id)),
    );
    return { busy: false, task };
  }

  async #run(task, control) {
    try {
      await this.#prepare(task, control);
      await this.#fixAndCheck(task, control);
      await this.#commit(task);
      await this.#startTrial(task, control);
    } catch (err) {
      if (control.cancelled) await this.#end(task, 'cancelled', 'やめました');
      else {
        const msg = err instanceof Failure ? err.message : `思いがけないエラー：${err.message}`;
        await this.#end(task, 'failed', msg);
      }
    }
  }

  #stopIfCancelled(control) {
    if (control.cancelled) throw new Failure('やめました');
  }

  async #prepare(task, control) {
    await mkdir(this.workDir, { recursive: true });
    const r = await inGitQueue(() =>
      git(this.repoDir, ['worktree', 'add', task.workDir, '-b', task.branch]),
    );
    if (!r.ok) throw new Failure(`作業場所を作れませんでした：${firstLine(r.stderr)}`);
    await this.#log(task, `作業場所を作りました（枝 ${task.branch}）`);
    this.#stopIfCancelled(control);
    const target = fixTarget(task.project);
    if (target.isApp) await this.#prepareApp(task, control, target);
    this.#stopIfCancelled(control);
    const out = await runCommand(this.npmBin, ['ci', '--no-audit', '--no-fund'], {
      cwd: path.join(task.workDir, target.srcRel),
      env: this.#stepEnv(target),
      timeoutMs: this.stepTimeoutMs,
      control,
    });
    this.#stopIfCancelled(control);
    if (out.code !== 0) {
      throw new Failure(
        `部品の用意（npm ci）に失敗しました：${firstLine(out.stderr || out.stdout)}`,
      );
    }
  }

  // アプリの準備：番号を決め、src が無ければひな形を写し、project.json に app を足す
  // （作業場所の中だけで行う。コミットされるまで main には何も残らない）
  async #prepareApp(task, control, target) {
    const srcDir = path.join(task.workDir, target.srcRel);
    const jsonFile = path.join(task.workDir, target.projectJsonRel);
    let alloc;
    try {
      alloc = await allocateAppPort(task.workDir, target.id);
    } catch (err) {
      throw new Failure(err.message);
    }
    let data = {};
    try {
      data = JSON.parse(await readFile(jsonFile, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT')
        throw new Failure('project.json を読めませんでした（壊れています）');
    }
    if (!existsSync(srcDir)) {
      const template = path.join(this.repoDir, TEMPLATE_REL);
      if (!existsSync(template)) throw new Failure(`ひな形が見つかりません：${TEMPLATE_REL}`);
      await cp(template, srcDir, {
        recursive: true,
        filter: (p) => path.basename(p) !== 'node_modules',
      });
      const title =
        typeof data.title === 'string' && data.title.trim() ? data.title.trim() : target.id;
      await writeFile(
        path.join(srcDir, 'app-info.json'),
        JSON.stringify({ title }, null, 2) + '\n',
        'utf8',
      );
      control.baseline = await snapshotDir(srcDir); // 直す担当が何もしなかったかを見分ける
      await this.#log(task, 'ひな形を写しました');
    }
    // 種類は持ち主が決める。黙って Web アプリにはしない（port が無いだけなら、ここで番号を足す）
    if (data.app?.kind !== 'web') throw new Failure(kindRefusal(kindOf(data)));
    if (alloc.fresh) {
      data.app = { ...data.app, port: alloc.port };
      await mkdir(path.dirname(jsonFile), { recursive: true });
      await writeFile(jsonFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
      await this.#log(task, `アプリの番号を ${alloc.port} にしました`);
    }
    task.appPort = alloc.port;
    control.projectJson = await readFile(jsonFile, 'utf8').catch(() => null);
    await this.#log(task, `アプリの作業場所は ${target.srcRel}（番号 ${alloc.port}）`);
  }

  // 直す担当が project.json を書き換えていたら、ポータルが書いた中身に戻す
  async #guardProjectJson(task, control, target) {
    if (!target.isApp || control.projectJson === undefined) return;
    const file = path.join(task.workDir, target.projectJsonRel);
    const now = await readFile(file, 'utf8').catch(() => null);
    if (now === control.projectJson) return;
    if (control.projectJson === null) await rm(file, { force: true });
    else await writeFile(file, control.projectJson, 'utf8');
    await this.#log(task, 'project.json の変更は取り入れません（元に戻しました）');
  }

  async #askAgent(task, control, prompt, resume) {
    const target = fixTarget(task.project);
    const args = ['-p', prompt.startsWith('-') ? ` ${prompt}` : prompt];
    args.push('--output-format', 'json', '--model', 'sonnet');
    if (resume) args.push('--resume', task.sessionId);
    args.push(
      '--append-system-prompt',
      agentSystem(target),
      '--allowedTools',
      ...agentTools(task.workDir, target),
    );
    control.timedOut = false;
    const out = await runCommand(this.claudeBin, args, {
      cwd: task.workDir,
      env: this.env,
      timeoutMs: this.agentTimeoutMs,
      control,
    });
    await this.#guardProjectJson(task, control, target);
    this.#stopIfCancelled(control);
    if (control.timedOut) {
      throw new Failure(
        `直す担当が時間切れです（${Math.round(this.agentTimeoutMs / 60000)} 分待ちました）`,
      );
    }
    const parsed = parseOutput(out);
    if (!parsed.ok) throw new Failure(`直す担当の呼び出しに失敗しました：${parsed.text}`);
    if (parsed.sessionId) task.sessionId = parsed.sessionId;
    const denied = deniedPaths(out.stdout);
    if (denied.length) {
      await this.#log(
        task,
        `許可が下りなかった操作が ${denied.length} 件ありました：${denied.slice(0, 3).join('、')}`,
      );
    }
    task.summary = parsed.text.slice(0, 600);
    await this.#log(task, `直す担当の答え：${firstLine(parsed.text) || '（空でした）'}`);
  }

  // 作業場所の、対象の src の中で変わったファイル
  async #changedFiles(task, target) {
    const st = await git(task.workDir, ['status', '--porcelain', '-uall']);
    if (!st.ok) throw new Failure(`変更を確かめられませんでした：${firstLine(st.stderr)}`);
    const all = st.stdout
      .split('\n')
      .filter((l) => l.trim())
      .map((l) =>
        l
          .slice(3)
          .replace(/^.* -> /, '')
          .replace(/^"|"$/g, ''),
      );
    const inside = (f) => f.startsWith(`${target.srcRel}/`);
    return {
      inSrc: all.filter(inside),
      // アプリの project.json は、ポータルが書いた分（直す担当の変更は戻してある）だけコミットする
      outside: all.filter((f) => !inside(f) && f !== target.projectJsonRel),
    };
  }

  async #needChanges(task, control) {
    const target = fixTarget(task.project);
    const { inSrc, outside } = await this.#changedFiles(task, target);
    if (outside.length) {
      await this.#log(task, `${target.srcRel} の外の変更は取り入れません：${outside.join('、')}`);
    }
    if (inSrc.length === 0) throw new Failure('変更がありませんでした');
    if (control.baseline) {
      // ひな形を写した作業：ひな形のままなら、直す担当は何もしなかった
      const nowSnap = await snapshotDir(path.join(task.workDir, target.srcRel));
      const same =
        nowSnap.size === control.baseline.size &&
        [...nowSnap].every(([k, v]) => control.baseline.get(k) === v);
      if (same) throw new Failure('変更がありませんでした（ひな形のままです）');
    }
    return inSrc;
  }

  async #verify(task, control) {
    const target = fixTarget(task.project);
    const steps = [
      ['npm test', ['test']],
      ['npm run lint', ['run', 'lint']],
    ];
    for (const [label, args] of steps) {
      const out = await runCommand(this.npmBin, args, {
        cwd: path.join(task.workDir, target.srcRel),
        env: this.#stepEnv(target),
        timeoutMs: this.stepTimeoutMs,
        control,
      });
      this.#stopIfCancelled(control);
      if (out.code !== 0) {
        const text = `${out.stdout}\n${out.stderr}`.trim();
        await this.#log(task, `${label}：通りませんでした`);
        return { ok: false, label, tail: tailOf(text, 3000) };
      }
      await this.#log(task, `${label}：通りました`);
    }
    return { ok: true };
  }

  async #fixAndCheck(task, control) {
    await this.#setState(task, 'fixing');
    await this.#log(task, '直す担当に頼みました');
    const prompt = `${task.instruction}\n\n${agentRules(fixTarget(task.project))}`;
    await this.#askAgent(task, control, prompt, false);
    await this.#needChanges(task, control);

    await this.#setState(task, 'checking');
    let v = await this.#verify(task, control);
    if (!v.ok) {
      await this.#log(task, '直す担当にもう一度だけ直してもらいます');
      await this.#setState(task, 'fixing');
      const again = `${v.label} が通りませんでした。出力の終わりの部分です。直して、もう一度通してください。\n\n${v.tail}`;
      await this.#askAgent(task, control, again, Boolean(task.sessionId));
      await this.#needChanges(task, control);
      await this.#setState(task, 'checking');
      v = await this.#verify(task, control);
      if (!v.ok) {
        throw new Failure(
          `${v.label} が通りませんでした（やり直しても直りませんでした）：\n${tailOf(v.tail, 600)}`,
        );
      }
    }
  }

  async #commit(task) {
    const target = fixTarget(task.project);
    const first = firstLine(task.instruction).slice(0, 50);
    const msg = `${target.tag} ${first}`;
    const paths = [target.srcRel, ...(target.isApp ? [target.projectJsonRel] : [])];
    const done = await inGitQueue(async () => {
      const add = await git(task.workDir, ['add', '--', ...paths]);
      if (!add.ok) return `記録（add）に失敗しました：${firstLine(add.stderr)}`;
      // パスを付けて、src（と、ポータルが書いた project.json）の外が入らないようにする
      const c = await git(task.workDir, ['commit', '-m', msg, '--', ...paths]);
      if (!c.ok) return `記録（commit）に失敗しました：${firstLine(c.stderr || c.stdout)}`;
      return '';
    });
    if (done) throw new Failure(done);
    const sha = await git(task.workDir, ['rev-parse', '--short', 'HEAD']);
    task.commit = sha.stdout.trim() || null;
    await this.#log(task, `コミットしました（${task.commit ?? '番号不明'}）`);
  }

  // ---- 試作（番号の範囲から、作業ごとに 1 つ） ----

  // 空いている番号を 1 つ作業に割り当てる。無ければ null
  async #takePort() {
    for (const port of this.trialPorts) {
      if (this.takenPorts.has(port)) continue;
      this.takenPorts.add(port); // await の前に押さえて、同時の取り合いを防ぐ
      if (await portInUse(port)) {
        this.takenPorts.delete(port);
        continue;
      }
      return port;
    }
    return null;
  }

  // その作業自身の試作だけを止めて、番号を返す
  async #stopTrial(id) {
    const t = this.trials.get(id);
    if (!t) return;
    this.trials.delete(id);
    this.takenPorts.delete(t.port);
    t.stopping = true;
    const c = t.child;
    if (c.exitCode !== null || c.signalCode !== null) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        c.kill('SIGKILL');
        resolve();
      }, 3000);
      c.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      c.kill();
    });
  }

  // アプリの試作の前に、src/seed.js があればサンプルデータを入れる（失敗しても試作は続ける）
  async #seedTrial(task, control, target, trialEnv) {
    const srcDir = path.join(task.workDir, target.srcRel);
    if (!existsSync(path.join(srcDir, 'seed.js'))) return;
    this.#stopIfCancelled(control);
    const out = await runCommand(process.execPath, ['seed.js'], {
      cwd: srcDir,
      env: trialEnv,
      timeoutMs: SEED_TIMEOUT_MS,
      control,
    });
    this.#stopIfCancelled(control);
    if (out.code === 0) {
      await this.#log(task, 'サンプルデータを入れました');
    } else {
      const text = `${out.stdout}\n${out.stderr}`.trim();
      await this.#log(task, `サンプルデータを入れられませんでした：${tailOf(text, 300)}`);
    }
  }

  async #startTrial(task, control) {
    const port = await this.#takePort();
    if (port === null) {
      throw new Failure(
        `試作の番号（${this.trialPorts.join('・')}）がすべて使われています。終わってからもう一度頼んでください`,
      );
    }
    try {
      await this.#runTrial(task, control, port);
    } catch (err) {
      await this.#stopTrial(task.id);
      this.takenPorts.delete(port); // 起動の前に失敗したときの分
      throw err;
    }
  }

  async #runTrial(task, control, port) {
    const target = fixTarget(task.project);
    const dataDir = path.join(this.workDir, `${task.id}-data`);
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    let trialEnv;
    if (target.isApp) {
      // アプリの試作：データは空の置き場だけ。本物のデータも auth.json も写さない。ログインは動いているポータルに確かめに行く
      trialEnv = {
        ...stripSecrets(this.env),
        PORT: String(port),
        APP_DATA_DIR: dataDir,
        PORTAL_URL: `http://127.0.0.1:${this.portal.port}`,
        PORTAL_PORT: String(this.portal.port),
        PORTAL_COOKIE: this.portal.cookie,
      };
      await this.#seedTrial(task, control, target, trialEnv);
    } else {
      try {
        await copyFile(path.join(this.dataDir, 'auth.json'), path.join(dataDir, 'auth.json'));
      } catch {
        // ログインの設定が無ければ、試作もログインできない
      }
      trialEnv = {
        ...this.env,
        PORT: String(port),
        REPO_DIR: task.workDir,
        PORTAL_DATA_DIR: dataDir,
        PORTAL_GIT_PUSH: '0',
        CLAUDE_BIN: '/bin/false',
      };
    }
    this.#stopIfCancelled(control);
    const child = spawn(process.execPath, ['server.js'], {
      cwd: path.join(task.workDir, target.srcRel),
      env: trialEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const trial = { id: task.id, port, child, stopping: false, tail: '' };
    const keep = (c) => {
      trial.tail = tailOf(trial.tail + c, 1000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (err) => keep(String(err.message)));
    child.on('exit', () => {
      if (!trial.stopping && this.trials.get(task.id) === trial && ACTIVE.has(task.state)) {
        this.#log(task, '試作が止まりました').catch(() => {});
      }
    });
    this.trials.set(task.id, trial);
    task.trialPort = port;
    const until = Date.now() + this.healthWaitMs;
    for (;;) {
      this.#stopIfCancelled(control);
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Failure(`試作が起動しませんでした：${firstLine(trial.tail)}`);
      }
      const h = await httpGet(port, '/health');
      if (h?.status === 200 && h.body === 'ok') break;
      if (Date.now() > until)
        throw new Failure('試作が起動しませんでした（/health が返事をしません）');
      await sleep(150);
    }
    this.#stopIfCancelled(control);
    await this.#log(task, `試作を起動しました（番号 ${port}）`);
    task.hasTry = target.isApp && this.#hasTry(task, target);
    await this.#setState(task, 'trial');
  }

  // ---- 本番に反映 ----

  // 戻り値：{ ok: true } か { ok: false, error }
  async reflect(id) {
    await this.ready();
    const task = this.tasks.get(id);
    if (!task) return { ok: false, error: '作業が見つかりません' };
    if (task.state !== 'trial') return { ok: false, error: '試作で確認待ちの作業だけ反映できます' };
    // 反映は全体で 1 つずつ。ほかが動いている間は順番待ち（先に印を付けて、二重の押下を防ぐ）
    if (this.#releaseBusy()) {
      task.state = 'queued';
      this.releaseQueue.push(id);
      await this.#log(task, '反映の順番待ちです。前の反映が終わったら始めます');
      await this.#notify(task);
      return { ok: true };
    }
    return this.#doReflect(task);
  }

  #releaseBusy() {
    return [...this.tasks.values()].some((t) => t.state === 'releasing');
  }

  // 前の反映が終わったら、順番待ちの先頭を始める
  async #startNextRelease() {
    if (this.closed || this.#releaseBusy()) return;
    while (this.releaseQueue.length) {
      const task = this.tasks.get(this.releaseQueue.shift());
      if (task?.state !== 'queued') continue;
      await this.#doReflect(task);
      return;
    }
  }

  async #doReflect(task) {
    const id = task.id;
    task.state = 'releasing';
    this.reflecting.add(id);
    try {
      await this.#log(task, '反映を始めます。試作を止めます');
      this.#stopTry(id);
      await this.#stopTrial(id);
      const merged = await inGitQueue(async () => {
        const m = await git(this.repoDir, ['merge', '--no-edit', task.branch]);
        if (m.ok) return '';
        await git(this.repoDir, ['merge', '--abort']);
        return firstLine(m.stderr || m.stdout) || 'マージできませんでした';
      });
      if (merged) {
        throw new Failure(`main に取り入れられませんでした（元に戻しました）：${merged}`);
      }
      await this.#log(task, 'main に取り入れました');
      if (this.push) {
        const p = await inGitQueue(() => git(this.repoDir, ['push']));
        await this.#log(
          task,
          p.ok ? 'push しました' : `push に失敗しました：${firstLine(p.stderr)}`,
        );
      }
      const sha = await git(this.repoDir, ['rev-parse', '--short', 'HEAD']);
      task.releaseSha = sha.stdout.trim() || null;
      task.releaseStartedAt = this.now();
      await this.#log(task, '本番の入れ替えを頼みました。結果を待っています');
      this.#spawnRelease(task);
      this.#watch();
    } catch (err) {
      await this.#end(
        task,
        'failed',
        err instanceof Failure ? err.message : `思いがけないエラー：${err.message}`,
      );
      return { ok: false, error: task.result };
    } finally {
      this.reflecting.delete(id);
    }
    return { ok: true };
  }

  // release.sh はポータル自身を再起動するので、ポータルの子としては動かさない（切り離す）
  #spawnRelease(task) {
    const target = fixTarget(task.project);
    const tokens =
      typeof this.releaseCmd === 'string' ? splitCommand(this.releaseCmd) : [...this.releaseCmd];
    // アプリは `--app <id>` を渡す（{project} を書いてあればその位置、無ければ末尾に足す）
    if (target.isApp && !tokens.some((t) => t.includes('{project}'))) {
      tokens.push('--app', '{project}');
    }
    const fill = (s) =>
      s
        .replaceAll('{id}', task.id)
        .replaceAll('{repo}', this.repoDir)
        .replaceAll('{releases}', this.#releasesFor(target))
        .replaceAll('{project}', task.project);
    const [bin, ...rest] = tokens.map(fill);
    const r = resolveCommand(bin, rest);
    let child;
    try {
      child = spawn(r.cmd, r.args, {
        cwd: os.homedir(),
        env: this.env,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: r.shell,
      });
    } catch (err) {
      this.#releaseFailedToStart(task, String(err.message));
      return;
    }
    child.on('error', (err) => this.#releaseFailedToStart(task, String(err.message)));
    child.on('exit', (code) => {
      if (code || target.isApp) {
        this.#resolveReleasing(task, { exitCode: code }).catch(() => {});
      }
    });
    child.unref();
  }

  #releaseFailedToStart(task, why) {
    if (task.state !== 'releasing') return;
    this.#end(task, 'failed', `反映の起動に失敗しました：${why}`).catch(() => {});
  }

  // 反映中の作業の結果を、history.log から読む。ポータルの起動時と、状態を見に来たときに呼ぶ
  // 反映中の作業がある間だけ、pollMs ごとに結果を見に行く。
  // release.sh はポータルを再起動するので、「成功」の行は再起動のあとに書かれる。誰も画面を開いていなくても拾う
  #watch() {
    if (this.closed || this.watcher) return;
    if (![...this.tasks.values()].some((t) => t.state === 'releasing')) return;
    let busy = false;
    this.watcher = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        await this.refresh();
      } catch (err) {
        console.error(err);
      } finally {
        busy = false;
      }
    }, this.pollMs);
    this.watcher.unref();
  }

  #unwatch() {
    clearInterval(this.watcher);
    this.watcher = null;
  }

  // 見回りを止める（サーバーの終了・テストの片付け用）
  close() {
    this.closed = true;
    this.#unwatch();
  }

  async refresh() {
    await this.ready();
    for (const t of this.tasks.values()) {
      if (t.state === 'releasing') await this.#resolveReleasing(t);
    }
    if (this.watcher && ![...this.tasks.values()].some((t) => t.state === 'releasing')) {
      this.#unwatch(); // 反映中が無くなったので止める
    } else this.#watch();
  }

  async #resolveReleasing(task, { exitCode = null } = {}) {
    if (this.resolving.has(task.id)) return;
    if (!task.releaseStartedAt) {
      if (this.reflecting.has(task.id)) return; // いま反映の処理の途中
      await this.#end(
        task,
        'failed',
        '反映の途中で止まりました。記録（history.log）を見てください',
      );
      return;
    }
    this.resolving.add(task.id);
    try {
      let text = '';
      try {
        const dir = this.#releasesFor(fixTarget(task.project));
        text = await readFile(path.join(dir, 'history.log'), 'utf8');
      } catch {
        // まだ記録が無い
      }
      const shas = [task.releaseSha, task.commit].filter(Boolean);
      const since = task.releaseStartedAt - 2000;
      for (const line of text.split('\n')) {
        if (!shas.some((s) => line.includes(s))) continue;
        const stamp = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)/.exec(line);
        if (stamp && new Date(`${stamp[1]}T${stamp[2]}`).getTime() < since) continue;
        if (line.includes('成功')) {
          const name = /成功: (\S+)/.exec(line)?.[1];
          await this.#end(task, 'done', `本番に反映しました${name ? `（版 ${name}）` : ''}`);
          return;
        }
        if (line.includes('失敗')) {
          await this.#end(
            task,
            'failed',
            fixTarget(task.project).isApp
              ? '失敗しました。前の版があれば戻し、無ければアプリを止めています。コードは main に入っています'
              : '失敗（前の版に戻しました）。コードは main に入っていますが、本番は前の版のままです',
          );
          return;
        }
      }
      if (exitCode) {
        await this.#end(task, 'failed', `反映の起動に失敗しました（終了コード ${exitCode}）`);
      } else if (this.now() - task.releaseStartedAt > this.releaseWaitMs) {
        await this.#end(task, 'failed', '結果が分かりません。記録を見てください（history.log）');
      }
    } finally {
      this.resolving.delete(task.id);
    }
  }

  // ---- やめる・片付け ----

  // 戻り値：{ ok: true } か { ok: false, error }
  async cancel(id) {
    await this.ready();
    const task = this.tasks.get(id);
    if (!task || !ACTIVE.has(task.state))
      return { ok: false, error: '動いている作業ではありません' };
    if (task.state === 'releasing') {
      return { ok: false, error: '反映中はやめられません。結果が出るまでお待ちください' };
    }
    const control = this.controls.get(id);
    if (control && BEFORE_TRIAL.has(task.state)) {
      control.cancelled = true; // 動いている処理が気づいて、片付けまで行う
      control.child?.kill();
      return { ok: true };
    }
    await this.#end(task, 'cancelled', 'やめました');
    return { ok: true };
  }

  // 終わりにして、作業場所・枝・試作用の置き場を片付ける
  async #end(task, state, result) {
    const wasReleasing = task.state === 'releasing';
    await this.#stopTrial(task.id);
    this.#stopTry(task.id);
    this.releaseQueue = this.releaseQueue.filter((id) => id !== task.id);
    task.state = state;
    task.result = result;
    task.finishedAt = this.now();
    await this.#log(task, `${STATES[state]}：${result}`);
    await this.#notify(task);
    await this.#cleanup(task);
    if (wasReleasing) await this.#startNextRelease();
  }

  async #cleanup(task) {
    const dir = task.workDir;
    if (!dir) return;
    await inGitQueue(async () => {
      await git(this.repoDir, ['worktree', 'remove', '--force', dir]);
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      await git(this.repoDir, ['worktree', 'prune']);
      await git(this.repoDir, ['branch', '-D', task.branch]);
    });
    await rm(path.join(this.workDir, `${task.id}-data`), { recursive: true, force: true }).catch(
      () => {},
    );
  }
}
