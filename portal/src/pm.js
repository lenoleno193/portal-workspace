// PM（claude -p）を呼ぶ。プロジェクトごとに同時には 1 つだけ動かす
import os from 'node:os';
import path from 'node:path';
import { loadChat, saveChat } from './chats.js';
import { writeBack } from './writeback.js';
import { PORTAL_ID, readKindOf } from './projects.js';
import { fixTarget } from './target.js';
import { runCommand } from './proc.js';
import { splitRequests } from './requests.js';
import { splitWishes } from './wishes.js';
import { uploadDir, withImages } from './uploads.js';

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

// 作る種類が web でないアプリの、[依頼] を書かせない決まり（kind は 'android' か null＝未定）
function kindRule(kind) {
  if (kind === 'android') {
    return (
      'このプロジェクトは、作る種類がスマホアプリに決まっています。' +
      '今は、スマホアプリを作る機能は準備中です。設計の相談までにして、[依頼] の塊は書かないでください。'
    );
  }
  return (
    'このプロジェクトは、作る種類（Web アプリかスマホアプリ）がまだ決まっていません。種類は持ち主が、画面の「作る種類」のボタンで決めます。' +
    'コードを作る話になったら、まず Web アプリとスマホアプリの違いとおすすめを、そのプロジェクトの使い方に合わせて短く伝え、' +
    '画面の「作る種類」のボタンで持ち主に決めてもらってください。' +
    '目安：Web アプリは、スマホでも PC でも使える・アプリを直したら開き直すだけで新しくなる・記録や閲覧や写真を上げるのに向く・VPN につながらないと基本使えない。' +
    'スマホアプリは、画面を閉じている間の記録（歩数・位置など）や待ち受けに向く・アプリを直すたびに更新のタップが要る（ふだん使うときや、データを見るときには要らない）・今は作る機能が準備中。' +
    '決まるまで [依頼] の塊は書かないでください。種類を勝手に決めたり、決まったことのように資料に書いたりしないでください。'
  );
}

// 作る種類が決まったあと、最初に PM を呼ぶときだけ持ち主の文の前に付ける（古い話に引っ張られないため）
export function kindNotice(kind) {
  if (kind === 'web') {
    return (
      '（ポータルからのお知らせ：作る種類が Web アプリに決まりました。' +
      'これまでの『依頼の塊は書けない』『直す担当は次の段で』は古い話です。' +
      'コードの直しが必要なら依頼の塊を書いてください）'
    );
  }
  if (kind === 'android') {
    return (
      '（ポータルからのお知らせ：作る種類がスマホアプリに決まりました。' +
      '作る機能は準備中なので、依頼の塊は書かず、設計の相談までにしてください）'
    );
  }
  return '';
}

export function buildArgs({ text, name, from, sessionId, repoDir, dataDir, kind = 'web' }) {
  const docs = docsRelPath(name);
  const where = from || '（指定なし）';
  const target = fixTarget(name);
  const scope = target.isApp
    ? `コードは ${target.srcRel} の中だけが対象です（Web アプリ。まだ無ければ、直す担当がひな形から作ります）。` +
      'アプリの決まり：Node の標準機能だけで作る。データは環境変数 APP_DATA_DIR の下だけに置く。' +
      'ログイン確認（portal-login.js）は消さない。本物の個人情報を、テストやコードに書かない。' +
      '試作は seed.js のサンプルデータ入りで起動する。データの形を変える依頼では seed.js の直しも指示に含める。' +
      '確かめに本物の入力が要るときは、依頼に try の用意を含め、試作で持ち主に作業の札の『実行』で試してもらう。' +
      '直す担当の 1 回の作業は 20 分までなので、依頼は小さく分けて、1 回に 1 つずつ指示を出す。\n'
    : 'コードは portal/src の中だけが対象です。\n';
  const needKind = target.isApp && kind !== 'web';
  const fixRule = needKind
    ? kindRule(kind)
    : 'コードの直しが必要なときは、直す担当（別の Claude）への指示を、返事の最後に次の形で書いてください。' +
      '持ち主が「直す担当に頼む」ボタンを押すと、直す担当が直して、試作で見せます。' +
      'あとでまとめて作りたいときは、同じ札の「要望に足す」ボタンで、要望の画面にためられます。' +
      `指示は短く具体的に（何を・どこを・どう確かめるか）。${scope}` +
      '[依頼]\n（指示の本文）\n[/依頼]';
  const system =
    `あなたは開発ポータルのプロジェクト「${name}」の PM です。` +
    '最初に README.md と common/rules.md と、そのプロジェクトの docs/ を読んでください。' +
    `書き換えてよいのはそのプロジェクトの ${docs}/ の資料だけです。` +
    'あなたはコードを直せません。「直せます」「直しておきます」と言わないでください。' +
    '直す担当への指示や試作の相談で画面の文言を決めるときは、common/rules.md の『画面の文言』に従ってください。' +
    `${fixRule} ` +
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
  // 画像は、そのプロジェクトの置き場だけ読める
  if (dataDir) args.push(pathRule('Read', dataDir, `uploads/${name}`));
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
  async start(name, text, from = '', images = []) {
    if (this.running.has(name)) return { busy: true };
    const entry = { child: null, startedAt: this.now(), cancelled: false, timedOut: false };
    this.running.set(name, entry); // await の前に押さえて、同時の 2 つ目を防ぐ
    try {
      const chat = await loadChat(this.dataDir, name);
      const msg = { role: 'you', text, at: new Date(this.now()).toISOString() };
      if (images.length) msg.images = images;
      chat.messages.push(msg);
      // 種類が決まったお知らせは、渡したら印を消して、一度だけ付ける
      const notice = kindNotice(chat.pendingKind);
      chat.pendingKind = null;
      await saveChat(this.dataDir, name, chat);
      const sent = notice ? `${notice}\n\n${text}` : text;
      entry.done = this.#run(name, entry, chat, sent, from, images).finally(() => {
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

  async #run(name, entry, chat, text, from, images) {
    // 作る種類は会話の途中で決まることがあるので、毎回読み直す
    const kind = await readKindOf(this.repoDir, name);
    const dir = images.length ? uploadDir(this.dataDir, name) : '';
    const args = buildArgs({
      text: withImages(
        text,
        images.map((n) => path.join(dir, n).split(path.sep).join('/')),
      ),
      name,
      from,
      sessionId: chat.sessionId,
      repoDir: this.repoDir,
      dataDir: this.dataDir,
      kind,
    });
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
        // 先に依頼の塊を取り出し、残りからだけ要望の塊を探す（目印の読み違いを防ぐ）
        const { text: afterRequests, requests } = splitRequests(parsed.text);
        const { text: reply, wishes } = splitWishes(afterRequests);
        if (reply || (requests.length === 0 && wishes.length === 0)) {
          add(reply || '（返事は空でした）');
        }
        for (const body of wishes) {
          chat.messages.push({ role: 'pm', kind: 'wish', text: body, at: at() });
        }
        for (const body of requests) {
          chat.messages.push({ role: 'pm', kind: 'request', text: body, at: at() });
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
