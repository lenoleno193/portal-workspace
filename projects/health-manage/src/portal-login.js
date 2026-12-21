// ポータルのログインを借りる：届いた cookie のうち、ポータルの印だけをポータルに送って確かめる
// 失敗・例外・時間切れはすべて「未ログイン」（閉じる側に倒す）。成功だけ、短い間覚える
import { createHash } from 'node:crypto';

export const CACHE_MS = 30 * 1000;
export const TIMEOUT_MS = 3000;
export const MAX_CACHE = 100;
const VALUE_RE = /^[A-Za-z0-9._~-]{1,200}$/;

// Cookie ヘッダーから、name の値だけを取り出す（形が正しくなければ null）
export function pickCookie(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      const value = part.slice(i + 1).trim();
      return VALUE_RE.test(value) ? value : null;
    }
  }
  return null;
}

// 戻り値：async (cookieHeader) => ログイン済みか
export function createLoginChecker({
  portalUrl,
  cookieName,
  fetchImpl = fetch,
  now = Date.now,
  cacheMs = CACHE_MS,
  timeoutMs = TIMEOUT_MS,
  maxCache = MAX_CACHE,
}) {
  const cache = new Map(); // 印のハッシュ → 期限
  return async (cookieHeader) => {
    const value = pickCookie(cookieHeader, cookieName);
    if (!value) return false;
    const key = createHash('sha256').update(value).digest('hex');
    const t = now();
    const until = cache.get(key);
    if (until !== undefined) {
      if (until > t) return true;
      cache.delete(key);
    }
    try {
      const res = await fetchImpl(new URL('/api/session', portalUrl), {
        headers: { Cookie: `${cookieName}=${value}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status !== 204) return false;
    } catch {
      return false;
    }
    for (const [k, u] of cache) if (u <= t) cache.delete(k);
    while (cache.size >= maxCache) cache.delete(cache.keys().next().value);
    cache.set(key, t + cacheMs);
    return true;
  };
}
