// Claude の使用率を調べて持っておく（ヘッダーのメーター用）
// 定期タイマーは持たない。誰かが画面を見て get() を呼んだときだけ、古ければ裏で取り直す
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { writeJson } from './store.js';
import { runCommand } from './proc.js';
import { defaultClaudeBin } from './pm.js';

export const STALE_MS = 2 * 60 * 1000; // この時間より古い値は取り直す（失敗が続いても、この間隔でしか呼ばない）
export const MANUAL_GAP_MS = 15 * 1000; // 手で更新するときの、前の試みからの最短の間隔
export const TIMEOUT_MS = 60 * 1000;
export const WARN_PCT = 80;
export const CRIT_PCT = 95;

// 軽い呼び出し（約 800 トークン）。設定・ツール・MCP は読まず、会話も残さない
export const USAGE_ARGS = [
  '-p',
  '1',
  '--model',
  'haiku',
  '--tools',
  '',
  '--system-prompt',
  '1 とだけ返す',
  '--setting-sources',
  '',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--output-format',
  'stream-json',
  '--verbose',
];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// 保存された枠 { pct, resetsAt } を確かめる。形が違えば null
function cleanWindow(w) {
  if (!w || !isNum(w.pct) || w.pct < 0 || !isNum(w.resetsAt)) return null;
  return { pct: w.pct, resetsAt: w.resetsAt };
}

// claude の出力（1 行 1 JSON）から、使用率の行を探す。壊れた行は飛ばす。取れなければ null
export function parseUsage(stdout) {
  let found = null;
  for (const line of String(stdout).split('\n')) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    let obj;
    try {
      obj = JSON.parse(text);
    } catch {
      continue;
    }
    const windows = obj?.type === 'rate_limit_event' && obj.rate_limit_info?.unifiedWindows;
    if (!windows || typeof windows !== 'object') continue;
    const pick = (w) =>
      isNum(w?.utilization) && isNum(w?.resetsAt)
        ? cleanWindow({ pct: Math.round(w.utilization * 100), resetsAt: w.resetsAt })
        : null;
    const fiveHour = pick(windows.five_hour);
    const sevenDay = pick(windows.seven_day);
    if (fiveHour || sevenDay) found = { fiveHour, sevenDay }; // 最後の行を使う
  }
  return found;
}

export class UsageMonitor {
  constructor({ dataDir, claudeBin, env, cwd, now, enabled = true } = {}) {
    this.file = path.join(dataDir, 'usage.json');
    this.claudeBin = claudeBin ?? process.env.CLAUDE_BIN ?? defaultClaudeBin;
    this.env = env ?? process.env;
    this.cwd = cwd ?? dataDir;
    this.now = now ?? Date.now;
    this.enabled = enabled;
    this.timeoutMs = TIMEOUT_MS;
    this.value = this.#load(); // { fiveHour, sevenDay, at } か null
    this.lastAttempt = null; // 前に取り直し始めた時刻
    this.failed = false;
    this.running = null; // 動いている取り直し { control, done }
    this.closed = false;
  }

  #load() {
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!isNum(j?.at)) return null;
      const fiveHour = cleanWindow(j.fiveHour);
      const sevenDay = cleanWindow(j.sevenDay);
      return fiveHour || sevenDay ? { fiveHour, sevenDay, at: j.at } : null;
    } catch {
      return null; // 無い・壊れているときは、値なしで始める
    }
  }

  // 今の値をすぐ返す。古い・リセットを過ぎた枠があれば、裏で取り直しを始める
  get() {
    if (this.#isStale() && this.#gapPassed(STALE_MS)) this.#start();
    return this.snapshot();
  }

  snapshot() {
    return {
      fiveHour: this.value?.fiveHour ?? null,
      sevenDay: this.value?.sevenDay ?? null,
      at: this.value?.at ?? null,
      refreshing: Boolean(this.running),
      failed: this.failed,
    };
  }

  // 手で更新する。前の試みから 15 秒以内・取り直し中なら呼ばない
  refresh() {
    if (this.#gapPassed(MANUAL_GAP_MS)) this.#start();
    return this.snapshot();
  }

  #isStale() {
    if (!this.value) return true;
    const t = this.now();
    if (t - this.value.at >= STALE_MS || t < this.value.at) return true;
    return [this.value.fiveHour, this.value.sevenDay].some((w) => w && w.resetsAt * 1000 <= t);
  }

  #gapPassed(ms) {
    return this.lastAttempt === null || this.now() - this.lastAttempt >= ms;
  }

  #start() {
    if (!this.enabled || this.closed || this.running) return;
    this.lastAttempt = this.now();
    const control = {};
    const entry = { control };
    entry.done = this.#run(control).finally(() => {
      if (this.running === entry) this.running = null;
    });
    this.running = entry;
  }

  async #run(control) {
    const out = await runCommand(this.claudeBin, USAGE_ARGS, {
      cwd: this.cwd,
      env: this.env,
      timeoutMs: this.timeoutMs,
      control,
    });
    if (this.closed) return;
    // 終了コードが 0 でなくても、使用率の行があれば使う
    const parsed = parseUsage(out.stdout);
    if (!parsed) {
      this.failed = true; // 前の値は残す
      return;
    }
    this.failed = false;
    this.value = { ...parsed, at: this.now() };
    try {
      await writeJson(this.file, this.value);
    } catch (err) {
      console.error(`usage.json を保存できませんでした：${err.message}`);
    }
  }

  // テスト用：動いている取り直しが終わるまで待つ
  async wait() {
    await this.running?.done;
  }

  // サーバーが閉じるとき：動いている取り直しを止める
  close() {
    this.closed = true;
    const c = this.running?.control;
    if (c) {
      c.cancelled = true;
      c.child?.kill();
    }
  }
}

// ---- 画面に出す形 ----

const pad = (n) => String(n).padStart(2, '0');

// 日本時間（UTC+9）の「12/20 19:00」
export function jstText(sec) {
  const d = new Date(sec * 1000 + 9 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${d.getUTCHours()}:${pad(d.getUTCMinutes())}`;
}

function remainText(ms) {
  const min = Math.floor(ms / 60000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d > 0) return `${d} 日 ${h} 時間`;
  if (h > 0) return `${h} 時間 ${m} 分`;
  return `${m} 分`;
}

// 横に並べる短い残り（「あと 4 時間」）
function leftText(ms) {
  const min = Math.floor(ms / 60000);
  if (min >= 1440) return `あと ${Math.floor(min / 1440)} 日`;
  if (min >= 60) return `あと ${Math.floor(min / 60)} 時間`;
  return `あと ${min} 分`;
}

function ageText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return 'たった今の値';
  if (s < 3600) return `${Math.floor(s / 60)} 分前の値`;
  if (s < 86400) return `${Math.floor(s / 3600)} 時間前の値`;
  return `${Math.floor(s / 86400)} 日前の値`;
}

export const levelOf = (pct) => (pct >= CRIT_PCT ? 'crit' : pct >= WARN_PCT ? 'warn' : 'ok');
const LEVEL_WORD = { ok: '', warn: '残り少なめ', crit: 'もうすぐ上限' };

function windowView(key, name, w, nowMs) {
  if (!w) {
    return {
      key,
      name,
      num: '–',
      fill: 0,
      level: 'none',
      used: '値がまだありません',
      reset: '',
      left: '',
    };
  }
  const level = levelOf(w.pct);
  const word = LEVEL_WORD[level];
  const left = w.resetsAt * 1000 - nowMs;
  return {
    key,
    name,
    num: String(w.pct),
    left: left > 0 ? leftText(left) : '',
    fill: Math.min(100, w.pct),
    level,
    used: `${w.pct}% 使用${word ? `（${word}）` : ''}`,
    reset:
      left > 0
        ? `${jstText(w.resetsAt)} にリセット（あと ${remainText(left)}）`
        : 'まもなくリセットされます',
  };
}

// 画面（最初の HTML と /usage の JSON）に出す、文字・数字の入った形
export function usageDisplay(snap, nowMs) {
  const windows = [
    windowView('five', '5時間', snap.fiveHour, nowMs),
    windowView('seven', '週', snap.sevenDay, nowMs),
  ];
  const has = snap.at !== null;
  const note = snap.refreshing
    ? '更新しています…'
    : has
      ? ageText(nowMs - snap.at)
      : '値はまだありません';
  const error = snap.failed
    ? has
      ? '取れませんでした。前の値を出しています'
      : '取れませんでした'
    : '';
  const aria =
    'Claude の使用率。' +
    windows.map((w) => `${w.name}は${w.level === 'none' ? '値なし' : w.used}`).join('、') +
    '。押すと詳しく出ます';
  return { windows, note, error, refreshing: snap.refreshing, aria };
}
