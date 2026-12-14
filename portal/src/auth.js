// ログイン まわり：パスワードの保存と照合、間違いの回数制限、セッション
import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';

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

// セッション：乱数の ID をメモリに持つ。7 日で切れる
export class SessionStore {
  constructor(now = Date.now) {
    this.now = now;
    this.map = new Map();
  }

  create() {
    const id = randomBytes(32).toString('hex');
    this.map.set(id, this.now() + SESSION_MS);
    return id;
  }

  isValid(id) {
    if (!id) return false;
    const expires = this.map.get(id);
    if (expires === undefined) return false;
    if (expires <= this.now()) {
      this.map.delete(id);
      return false;
    }
    return true;
  }

  destroy(id) {
    this.map.delete(id);
  }
}
