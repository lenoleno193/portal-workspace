// 直す担当への作業：作業場所を作る → 直す → 確かめる → 試作で見せる → 本番に反映する
// 同時に動かす作業は全体で 1 つだけ。保存先は PORTAL_DATA_DIR/tasks/<id>.json
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setInterval, clearInterval } from 'node:timers';
import { copyFile, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { git, inGitQueue } from './writeback.js';
import { runCommand, resolveCommand } from './proc.js';
import { defaultClaudeBin, parseOutput, pathRule } from './pm.js';
import { writeJson } from './store.js';

export const STATES = {
  preparing: '準備中',
  fixing: '直している',
  checking: '確かめている',
  trial: '試作で確認待ち',
  releasing: '反映中',
  done: '反映した',
  failed: '失敗',
  cancelled: 'やめた',
};
const ACTIVE = new Set(['preparing', 'fixing', 'checking', 'trial', 'releasing']);
const BEFORE_TRIAL = new Set(['preparing', 'fixing', 'checking']);

export const AGENT_TIMEOUT_MS = 20 * 60 * 1000;
export const STEP_TIMEOUT_MS = 5 * 60 * 1000;
export const RELEASE_WAIT_MS = 5 * 60 * 1000;
export const RELEASE_POLL_MS = 5 * 1000; // 反映中の間、結果を見に行く間隔
const HEALTH_WAIT_MS = 20 * 1000;
const SHOW_FINISHED_MS = 24 * 60 * 60 * 1000;
const MAX_LOG = 200;
const SRC_REL = 'portal/src';

export const DEFAULT_RELEASE_CMD =
  'sudo systemd-run --quiet --collect --unit=portal-release-{id} --uid=lenon ' +
  '--setenv=HOME=/home/lenon {repo}/portal/deploy/release.sh';

export const AGENT_SYSTEM =
  'あなたは直す担当です。portal/src の中だけ直してください。' +
  'ロジックを変えたら単体テストも直してください。' +
  '最後に npm test と npm run lint を通してください。' +
  '何をしたかを日本語で 3 行以内で答えてください。';

// 書き込みの許可は作業場所の絶対の場所で渡す（直す担当が cd しても範囲がずれないように）
export const agentTools = (workDir) => [
  'Read',
  'Glob',
  'Grep',
  pathRule('Edit', workDir, SRC_REL),
  pathRule('Write', workDir, SRC_REL),
  'Bash(npm test:*)',
  'Bash(npm run lint:*)',
  'Bash(npx prettier:*)',
];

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
    this.trialPort = o.trialPort ?? (Number(e.PORTAL_TRIAL_PORT) || 8801);
    this.releaseCmd = o.releaseCmd ?? e.PORTAL_RELEASE_CMD ?? DEFAULT_RELEASE_CMD;
    this.releasesDir =
      o.releasesDir ?? e.PORTAL_RELEASES ?? path.join(os.homedir(), 'portal-releases');
    this.now = o.now ?? Date.now;
    this.onState = o.onState ?? null; // 状態が変わったときに呼ぶ（要望の状態を合わせる用）
    this.agentTimeoutMs = o.agentTimeoutMs ?? AGENT_TIMEOUT_MS;
    this.stepTimeoutMs = o.stepTimeoutMs ?? STEP_TIMEOUT_MS;
    this.releaseWaitMs = o.releaseWaitMs ?? RELEASE_WAIT_MS;
    this.healthWaitMs = o.healthWaitMs ?? HEALTH_WAIT_MS;
    this.pollMs = o.pollMs ?? RELEASE_POLL_MS;
    this.tasks = new Map(); // id → 作業
    this.controls = new Map(); // id → { child, cancelled, timedOut }（動いている最中だけ）
    this.runs = new Map(); // id → 動いている処理（テストで待つ用）
    this.trial = null; // { id, child, stopping, tail }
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
    for (const t of this.tasks.values()) {
      if (t.state === 'releasing') await this.#resolveReleasing(t);
      else if (ACTIVE.has(t.state)) {
        await this.#end(
          t,
          'failed',
          'ポータルが再起動したため、作業を中断しました。もう一度頼んでください',
        );
      }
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

  activeTask() {
    for (const t of this.tasks.values()) if (ACTIVE.has(t.state)) return t;
    return null;
  }

  get(id) {
    return this.tasks.get(id) ?? null;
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
    const hostName = /^\[.*\]/.test(host) ? host.replace(/\].*$/, ']') : host.replace(/:\d+$/, '');
    const trialUp = task.state === 'trial' && this.trial?.id === task.id;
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
      result: task.result ?? '',
      summary: task.summary ?? '',
      finishedAt: task.finishedAt ?? null,
      finishedAgoSec: active
        ? null
        : Math.max(0, Math.floor((this.now() - (task.finishedAt ?? task.updatedAt)) / 1000)),
      canReflect: task.state === 'trial',
      canCancel: active && task.state !== 'releasing',
    };
  }

  // 終わるまで待つ（テスト用）
  async wait(id) {
    await this.runs.get(id);
  }

  // 作業を 1 つ作って、裏で始める。すぐ戻る。ほかの作業が進んでいれば { busy: true, task }
  async create({ project, instruction }) {
    await this.ready();
    const busy = this.activeTask();
    if (busy) return { busy: true, task: busy };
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
    const out = await runCommand(this.npmBin, ['ci', '--no-audit', '--no-fund'], {
      cwd: path.join(task.workDir, SRC_REL),
      env: this.env,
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

  async #askAgent(task, control, prompt, resume) {
    const args = ['-p', prompt.startsWith('-') ? ` ${prompt}` : prompt];
    args.push('--output-format', 'json', '--model', 'sonnet');
    if (resume) args.push('--resume', task.sessionId);
    args.push(
      '--append-system-prompt',
      AGENT_SYSTEM,
      '--allowedTools',
      ...agentTools(task.workDir),
    );
    control.timedOut = false;
    const out = await runCommand(this.claudeBin, args, {
      cwd: task.workDir,
      env: this.env,
      timeoutMs: this.agentTimeoutMs,
      control,
    });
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

  // 作業場所の、portal/src の中で変わったファイル
  async #changedFiles(task) {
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
    return {
      inSrc: all.filter((f) => f.startsWith(`${SRC_REL}/`)),
      outside: all.filter((f) => !f.startsWith(`${SRC_REL}/`)),
    };
  }

  async #needChanges(task) {
    const { inSrc, outside } = await this.#changedFiles(task);
    if (outside.length) {
      await this.#log(task, `portal/src の外の変更は取り入れません：${outside.join('、')}`);
    }
    if (inSrc.length === 0) throw new Failure('変更がありませんでした');
    return inSrc;
  }

  async #verify(task, control) {
    const steps = [
      ['npm test', ['test']],
      ['npm run lint', ['run', 'lint']],
    ];
    for (const [label, args] of steps) {
      const out = await runCommand(this.npmBin, args, {
        cwd: path.join(task.workDir, SRC_REL),
        env: this.env,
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
    const prompt =
      `${task.instruction}\n\n【決まりごと】\n` +
      '- 直してよいのは portal/src の中だけです。\n' +
      '- ロジックを変えたら、単体テストも直してください。\n' +
      '- 最後に portal/src で npm test と npm run lint を通してください。';
    await this.#askAgent(task, control, prompt, false);
    await this.#needChanges(task);

    await this.#setState(task, 'checking');
    let v = await this.#verify(task, control);
    if (!v.ok) {
      await this.#log(task, '直す担当にもう一度だけ直してもらいます');
      await this.#setState(task, 'fixing');
      const again = `${v.label} が通りませんでした。出力の終わりの部分です。直して、もう一度通してください。\n\n${v.tail}`;
      await this.#askAgent(task, control, again, Boolean(task.sessionId));
      await this.#needChanges(task);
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
    const first = firstLine(task.instruction).slice(0, 50);
    const msg = `[portal] ${first}`;
    const done = await inGitQueue(async () => {
      const add = await git(task.workDir, ['add', '--', SRC_REL]);
      if (!add.ok) return `記録（add）に失敗しました：${firstLine(add.stderr)}`;
      // パスを付けて、portal/src の外が入らないようにする
      const c = await git(task.workDir, ['commit', '-m', msg, '--', SRC_REL]);
      if (!c.ok) return `記録（commit）に失敗しました：${firstLine(c.stderr || c.stdout)}`;
      return '';
    });
    if (done) throw new Failure(done);
    const sha = await git(task.workDir, ['rev-parse', '--short', 'HEAD']);
    task.commit = sha.stdout.trim() || null;
    await this.#log(task, `コミットしました（${task.commit ?? '番号不明'}）`);
  }

  // ---- 試作（8801 番） ----

  async #stopTrial() {
    const t = this.trial;
    if (!t) return;
    this.trial = null;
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

  async #startTrial(task, control) {
    await this.#stopTrial(); // 試作は 1 つだけ
    const port = this.trialPort;
    if (await portInUse(port)) {
      throw new Failure(`試作の番号 ${port} は、ほかで使われています`);
    }
    const dataDir = path.join(this.workDir, `${task.id}-data`);
    await mkdir(dataDir, { recursive: true });
    try {
      await copyFile(path.join(this.dataDir, 'auth.json'), path.join(dataDir, 'auth.json'));
    } catch {
      // ログインの設定が無ければ、試作もログインできない
    }
    this.#stopIfCancelled(control);
    const child = spawn(process.execPath, ['server.js'], {
      cwd: path.join(task.workDir, SRC_REL),
      env: {
        ...this.env,
        PORT: String(port),
        REPO_DIR: task.workDir,
        PORTAL_DATA_DIR: dataDir,
        PORTAL_GIT_PUSH: '0',
        CLAUDE_BIN: '/bin/false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const trial = { id: task.id, child, stopping: false, tail: '' };
    const keep = (c) => {
      trial.tail = tailOf(trial.tail + c, 1000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (err) => keep(String(err.message)));
    child.on('exit', () => {
      if (!trial.stopping && this.trial === trial && ACTIVE.has(task.state)) {
        this.#log(task, '試作が止まりました').catch(() => {});
      }
    });
    this.trial = trial;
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
    await this.#setState(task, 'trial');
  }

  // ---- 本番に反映 ----

  // 戻り値：{ ok: true } か { ok: false, error }
  async reflect(id) {
    await this.ready();
    const task = this.tasks.get(id);
    if (!task) return { ok: false, error: '作業が見つかりません' };
    if (task.state !== 'trial') return { ok: false, error: '試作で確認待ちの作業だけ反映できます' };
    task.state = 'releasing'; // 先に印を付けて、二重の押下を防ぐ
    this.reflecting.add(id);
    try {
      await this.#log(task, '反映を始めます。試作を止めます');
      await this.#stopTrial();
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
    const tokens =
      typeof this.releaseCmd === 'string' ? splitCommand(this.releaseCmd) : [...this.releaseCmd];
    const fill = (s) =>
      s
        .replaceAll('{id}', task.id)
        .replaceAll('{repo}', this.repoDir)
        .replaceAll('{releases}', this.releasesDir);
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
      if (code) this.#resolveReleasing(task, { exitCode: code }).catch(() => {});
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
        text = await readFile(path.join(this.releasesDir, 'history.log'), 'utf8');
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
            '失敗（前の版に戻しました）。コードは main に入っていますが、本番は前の版のままです',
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
    if (this.trial?.id === task.id) await this.#stopTrial();
    task.state = state;
    task.result = result;
    task.finishedAt = this.now();
    await this.#log(task, `${STATES[state]}：${result}`);
    await this.#notify(task);
    await this.#cleanup(task);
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
