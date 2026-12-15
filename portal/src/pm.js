// PM（claude -p）を呼ぶ。プロジェクトごとに同時には 1 つだけ動かす
import os from 'node:os';
import path from 'node:path';
import { loadChat, saveChat } from './chats.js';
import { writeBack } from './writeback.js';
import { PORTAL_ID, canUseFixer } from './projects.js';
import { runCommand } from './proc.js';
import { splitRequests } from './requests.js';
import { splitWishes } from './wishes.js';

export const TIMEOUT_MS = 10 * 60 * 1000;
export const LOGIN_MESSAGE =
  'ラズパイの Claude のログインが切れています（直し方は第 2 段で作ります）';
const LOGIN_RE = /oauth|authenticate|\b401\b|log ?in|logged in/i;

export const defaultClaudeBin = path.join(os.homedir(), '.local', 'bin', 'claude');

// 資料フォルダ（REPO_DIR からの相対パス。区切りは / ）
export function docsRelPath(name) {
  return name === PORTAL_ID ? 'portal/docs' : `projects/${name}/docs`;
}

// 書き込みの許可の決まり。repoDir があれば絶対の場所で書く（「//」で始まる形）。
// 相手が cd で場所を移しても、許可の範囲がずれないようにするため
export function pathRule(tool, repoDir, rel) {
  if (!repoDir) return `${tool}(${rel}/**)`;
  const abs = path.resolve(repoDir, rel).split(path.sep).join('/');
  return `${tool}(/${abs.startsWith('/') ? abs : `/${abs}`}/**)`;
}

export function buildArgs({ text, name, from, sessionId, repoDir }) {
  const docs = docsRelPath(name);
  const where = from || '（指定なし）';
  const canFix = canUseFixer(name);
  const fixRule = canFix
    ? 'コードの直しが必要なときは、直す担当（別の Claude）への指示を、返事の最後に次の形で書いてください。' +
      '持ち主が「直す担当に頼む」ボタンを押すと、直す担当が直して、試作で見せます。' +
      '指示は短く具体的に（何を・どこを・どう確かめるか）。コードは portal/src の中だけが対象です。\n' +
      '[依頼]\n（指示の本文）\n[/依頼]'
    : 'コードの直しが必要なときは、「このプロジェクトの直す担当は次の段で作ります」と伝えてください。' +
      '[依頼] の形は書かないでください。';
  const wishRule =
    '持ち主の「こうしたい」を、あとでまとめて作るために要望としてためられます。' +
    '要望として残すとよいことは、返事の最後に次の形で書いてください（1 つにつき 1 つの塊、本文は 500 文字まで）。' +
    '持ち主が「要望に足す」ボタンを押すと、要望の画面にたまります。\n' +
    '[要望]\n（要望の本文）\n[/要望]';
  const system =
    `あなたは開発ポータルのプロジェクト「${name}」の PM です。` +
    '最初に README.md と common/rules.md と、そのプロジェクトの docs/ を読んでください。' +
    `書き換えてよいのはそのプロジェクトの ${docs}/ の資料だけです。` +
    'あなたはコードを直せません。「直せます」「直しておきます」と言わないでください。' +
    `${fixRule} ${wishRule} ` +
    `持ち主はいま「${where}」を見ています。返事は日本語で短くしてください。`;
  const args = ['-p', text.startsWith('-') ? ` ${text}` : text, '--output-format', 'json'];
  args.push('--model', 'opus');
  if (sessionId) args.push('--resume', sessionId);
  args.push(
    '--append-system-prompt',
    system,
    '--allowedTools',
    'Read',
    'Glob',
    'Grep',
    pathRule('Edit', repoDir, docs),
    pathRule('Write', repoDir, docs),
  );
  return args;
}

// claude の出力（JSON）を読む。失敗の種類も見分ける
export function parseOutput({ code, stdout, stderr }) {
  let json = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    // JSON でなければ下で失敗として扱う
  }
  const resultText = typeof json?.result === 'string' ? json.result : '';
  const failed = code !== 0 || !json || json.is_error === true;
  if (!failed) {
    return { ok: true, text: resultText, sessionId: json.session_id ?? null };
  }
  const detail = [resultText, stderr, json ? '' : stdout].join('\n');
  if (LOGIN_RE.test(detail)) return { ok: false, login: true, text: LOGIN_MESSAGE };
  const line = detail.split('\n').find((l) => l.trim()) ?? '';
  return {
    ok: false,
    text: `PM の呼び出しに失敗しました（終了コード ${code}）${line ? `：${line.slice(0, 200)}` : ''}`,
  };
}

export class PmRunner {
  constructor({ repoDir, dataDir, claudeBin, push, timeoutMs, env, now } = {}) {
    this.repoDir = repoDir;
    this.dataDir = dataDir;
    this.claudeBin = claudeBin ?? process.env.CLAUDE_BIN ?? defaultClaudeBin;
    this.push = push ?? process.env.PORTAL_GIT_PUSH !== '0';
    this.timeoutMs = timeoutMs ?? TIMEOUT_MS;
    this.env = env ?? process.env;
    this.now = now ?? Date.now;
    this.running = new Map(); // 名前 → { child, startedAt, cancelled, timedOut, done }
  }

  status(name) {
    const r = this.running.get(name);
    return {
      running: Boolean(r),
      elapsedSec: r ? Math.floor((this.now() - r.startedAt) / 1000) : 0,
    };
  }

  // 発言を会話に足して、裏で PM を呼ぶ。すぐ戻る。動いている最中なら { busy: true }
  async start(name, text, from = '') {
    if (this.running.has(name)) return { busy: true };
    const entry = { child: null, startedAt: this.now(), cancelled: false, timedOut: false };
    this.running.set(name, entry); // await の前に押さえて、同時の 2 つ目を防ぐ
    try {
      const chat = await loadChat(this.dataDir, name);
      chat.messages.push({ role: 'you', text, at: new Date(this.now()).toISOString() });
      await saveChat(this.dataDir, name, chat);
      entry.done = this.#run(name, entry, chat, text, from).finally(() => {
        this.running.delete(name);
      });
    } catch (err) {
      this.running.delete(name);
      throw err;
    }
    return { busy: false };
  }

  // 動いている子プロセスだけを止める
  cancel(name) {
    const r = this.running.get(name);
    if (!r) return false;
    r.cancelled = true;
    r.child?.kill();
    return true;
  }

  // 終わるまで待つ（テスト用）
  async wait(name) {
    await this.running.get(name)?.done;
  }

  async #run(name, entry, chat, text, from) {
    const args = buildArgs({ text, name, from, sessionId: chat.sessionId, repoDir: this.repoDir });
    const outcome = await this.#spawn(entry, args);
    const at = () => new Date(this.now()).toISOString();
    const add = (t) => chat.messages.push({ role: 'pm', text: t, at: at() });

    if (entry.cancelled) {
      add('中止しました。');
    } else if (entry.timedOut) {
      add(
        `時間切れです（${Math.round(this.timeoutMs / 60000)} 分待ちました）。もう一度送ってください。`,
      );
    } else {
      const parsed = parseOutput(outcome);
      if (parsed.ok) {
        if (parsed.sessionId) chat.sessionId = parsed.sessionId;
        const afterWishes = splitWishes(parsed.text);
        const { text: reply, requests } = splitRequests(afterWishes.text);
        if (reply || (requests.length === 0 && afterWishes.wishes.length === 0)) {
          add(reply || '（返事は空でした）');
        }
        for (const body of afterWishes.wishes) {
          chat.messages.push({ role: 'pm', kind: 'wish', text: body, at: at() });
        }
        for (const body of requests) {
          if (canUseFixer(name)) {
            chat.messages.push({ role: 'pm', kind: 'request', text: body, at: at() });
          } else {
            add(`このプロジェクトの直す担当は次の段で作ります。（PM が出した指示：${body}）`);
          }
        }
      } else {
        add(parsed.text);
      }
    }
    // 中止・失敗でも、途中で資料を書いていれば書き戻す
    try {
      const note = await writeBack({
        repoDir: this.repoDir,
        name,
        docsRel: docsRelPath(name),
        push: this.push,
      });
      if (note) chat.messages.push({ role: 'pm', kind: 'note', text: note, at: at() });
    } catch (err) {
      chat.messages.push({
        role: 'pm',
        kind: 'note',
        text: `資料の書き戻しに失敗しました：${err.message}`,
        at: at(),
      });
    }
    await saveChat(this.dataDir, name, chat);
  }

  #spawn(entry, args) {
    return runCommand(this.claudeBin, args, {
      cwd: this.repoDir,
      env: this.env,
      timeoutMs: this.timeoutMs,
      control: entry,
    });
  }
}
