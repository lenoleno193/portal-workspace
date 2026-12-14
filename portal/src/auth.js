// ログイン まわり：パスワードの保存と照合、間違いの回数制限、セッション
import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { writeJson } from './store.js';

const scryptAsync = promisify(scrypt);
const KEY_LENGTH = 64;

export const MAX_FAILS = 5;
export const LOCK_MS = 30 * 1000;
export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

export function authFilePath(dataDir) {
  return path.join(dataDir, 'auth.json');
}

async function derive(password, salt) {
  return scryptAsync(password.normalize('NFC'), salt, KEY_LENGTH);
}

// auth.json を書く（ファイルの権限は 600）
export async function saveAuth(dataDir, username, password) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  const body = JSON.stringify({
    username,
    salt: salt.toString('hex'),
    hash: hash.toString('hex'),
  });
  const file = authFilePath(dataDir);
  await writeFile(file, body, { mode: 0o600 });
  await chmod(file, 0o600);
}

// auth.json を読む。まだ無いときは null
export async function loadAuth(dataDir) {
  try {
    const data = JSON.parse(await readFile(authFilePath(dataDir), 'utf8'));
    if (!data.username || !data.salt || !data.hash) return null;
    return data;
  } catch {
    return null;
  }
}

function safeEqual(a, b) {
  return a.length === b.length && timingSafeEqual(a, b);
}

// ユーザー名とパスワードの両方を、必ず両方とも比べる
export async function verifyLogin(auth, username, password) {
  const hash = await derive(String(password), Buffer.from(auth.salt, 'hex'));
  const passOk = safeEqual(hash, Buffer.from(auth.hash, 'hex'));
  const userOk = safeEqual(Buffer.from(String(username)), Buffer.from(auth.username));
  return passOk && userOk;
}

// 続けて間違えた回数を数え、5 回で 30 秒待たせる（アカウントは 1 つなので全体で数える）
export class LoginLimiter {
  constructor(now = Date.now) {
    this.now = now;
    this.fails = 0;
    this.lockedUntil = 0;
  }

  // 待たされている残り秒数（待たされていなければ 0）
  waitSeconds() {
    const rest = this.lockedUntil - this.now();
    return rest > 0 ? Math.ceil(rest / 1000) : 0;
  }

  failed() {
    this.fails += 1;
    if (this.fails >= MAX_FAILS) {
      this.lockedUntil = this.now() + LOCK_MS;
      this.fails = 0;
    }
  }

  succeeded() {
    this.fails = 0;
    this.lockedUntil = 0;
  }
}

// ログインの設定（auth.json）の「印」。パスワードが変わると変わる。セッションに持たせて比べる
export function authMark(auth) {
  if (!auth) return '';
  return createHash('sha256').update(`${auth.salt}:${auth.hash}`).digest('hex').slice(0, 16);
}

const hashId = (id) => createHash('sha256').update(String(id)).digest('hex');

// セッション：乱数の ID を覚える。7 日で切れる
// dir を渡すと dir/sessions.json に保存して、起動時に読み直す（再起動してもログインが続く）
// 保存するのは ID のハッシュと期限と印だけ（ファイルが漏れても、そのままは使えない）。dir が無ければメモリだけ
export class SessionStore {
  constructor(now = Date.now, { dir = null } = {}) {
    this.now = now;
    this.file = dir ? path.join(dir, 'sessions.json') : null;
    this.map = new Map(); // ID のハッシュ → { expires, mark }
    this.loading = null;
    this.saving = Promise.resolve();
  }

  // 保存したものを読む（初めの 1 回だけ）
  ready() {
    this.loading ??= this.#load();
    return this.loading;
  }

  async #load() {
    if (!this.file) return;
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      for (const s of data.sessions ?? []) {
        if (typeof s?.h === 'string' && s.expires > this.now()) {
          this.map.set(s.h, { expires: s.expires, mark: String(s.mark ?? '') });
        }
      }
    } catch {
      // まだ無い、または壊れている：空から始める
    }
  }

  // 保存し終わるまで待つ
  saved() {
    return this.saving;
  }

  #persist() {
    if (!this.file) return;
    for (const [h, s] of this.map) if (s.expires <= this.now()) this.map.delete(h);
    const sessions = [...this.map].map(([h, s]) => ({ h, expires: s.expires, mark: s.mark }));
    this.saving = writeJson(this.file, { sessions }).catch((err) => console.error(err));
  }

  create(mark = '') {
    const id = randomBytes(32).toString('hex');
    this.map.set(hashId(id), { expires: this.now() + SESSION_MS, mark });
    this.#persist();
    return id;
  }

  isValid(id, mark = '') {
    if (!id) return false;
    const h = hashId(id);
    const s = this.map.get(h);
    if (s === undefined) return false;
    if (s.expires <= this.now() || s.mark !== mark) {
      this.map.delete(h);
      this.#persist();
      return false;
    }
    return true;
  }

  destroy(id) {
    if (this.map.delete(hashId(id))) this.#persist();
  }
}
