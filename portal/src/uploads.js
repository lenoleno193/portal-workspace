// PM に送る画像：multipart の読み取り・確かめ・保存。置き場は PORTAL_DATA_DIR/uploads/<プロジェクトID>/
import { mkdir, writeFile, realpath, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { NAME_RE, isInside } from './projects.js';

export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
// 画像つきの送信の上限：4 枚 × 5MB ＋文字・区切りのぶん
export const MAX_UPLOAD_BODY = MAX_IMAGES * MAX_IMAGE_BYTES + 64 * 1024;
// 送る前に画面で縮める、長い辺の上限（px）。画面の script にも同じ値を渡す
export const IMAGE_MAX_EDGE = 1568;

const EXTS = new Set(['jpg', 'png', 'webp', 'gif']);
const TYPE_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
export const IMAGE_TYPES = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};
export const UPLOAD_NAME_RE = /^\d{8}-\d{6}-[0-9a-f]{8}\.(?:jpg|png|webp|gif)$/;

// multipart/form-data を読む。読めなければ null。fields は名前 → 文字、files は { field, filename, type, data }
export function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType ?? '');
  if (!m) return null;
  const delim = Buffer.from(`--${m[1] ?? m[2]}`);
  const fields = new Map();
  const files = [];
  let pos = buf.indexOf(delim);
  if (pos < 0) return null;
  for (;;) {
    pos += delim.length;
    if (buf[pos] === 45 && buf[pos + 1] === 45) break; // 「--」で終わり
    if (buf[pos] !== 13 || buf[pos + 1] !== 10) return null;
    pos += 2;
    const next = buf.indexOf(delim, pos);
    if (next < 0) return null;
    const part = buf.subarray(pos, Math.max(pos, next - 2)); // 区切りの前の改行は中身に含めない
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd < 0) return null;
    const head = part.subarray(0, headEnd).toString('utf8');
    const data = part.subarray(headEnd + 4);
    const name = /(?:^|[;\s])name="([^"]*)"/i.exec(head)?.[1];
    if (name !== undefined) {
      const filename = /filename="([^"]*)"/i.exec(head)?.[1];
      if (filename === undefined) fields.set(name, data.toString('utf8'));
      else {
        const type = /content-type:\s*([^\r\n;]+)/i.exec(head)?.[1]?.trim().toLowerCase() ?? '';
        files.push({ field: name, filename, type, data });
      }
    }
    pos = next;
  }
  return { fields, files };
}

// 中身の先頭の印から、画像の形式（拡張子）を返す。画像でなければ null
export function sniffImage(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  const head = buf.subarray(0, 6).toString('latin1');
  if (head === 'GIF87a' || head === 'GIF89a') return 'gif';
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

// 送られた画像の確かめ。{ ok: true, images: [{ ext, data }] } か { ok: false, error }
export function checkImages(files) {
  const list = files.filter((f) => f.filename !== '' || f.data.length > 0);
  if (list.length > MAX_IMAGES) return { ok: false, error: `画像は ${MAX_IMAGES} 枚までです` };
  const images = [];
  for (const f of list) {
    const label = f.filename || '画像';
    if (f.data.length === 0) return { ok: false, error: `${label} は空です` };
    if (f.data.length > MAX_IMAGE_BYTES) {
      return {
        ok: false,
        error: `${label} が大きすぎます（1 枚 ${MAX_IMAGE_BYTES / 1024 / 1024}MB までです）`,
      };
    }
    const fileExt = path.extname(f.filename).slice(1).toLowerCase();
    const extOk = !fileExt || EXTS.has(fileExt) || fileExt === 'jpeg';
    const ext = sniffImage(f.data);
    if (!TYPE_EXT[f.type] || !extOk || !ext) {
      return { ok: false, error: `${label} は使えません（JPEG・PNG・WebP・GIF の画像だけです）` };
    }
    images.push({ ext, data: f.data });
  }
  return { ok: true, images };
}

export function uploadDir(dataDir, id) {
  if (!NAME_RE.test(id)) throw new Error('名前が正しくありません');
  return path.join(dataDir, 'uploads', id);
}

// 名前はポータルが付ける（日時＋ランダムな文字）。元のファイル名は使わない。保存した名前の並びを返す
export async function saveImages(dataDir, id, images, now = Date.now()) {
  const dir = uploadDir(dataDir, id);
  await mkdir(dir, { recursive: true });
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const names = [];
  for (const img of images) {
    const name = `${stamp}-${randomBytes(4).toString('hex')}.${img.ext}`;
    await writeFile(path.join(dir, name), img.data, { flag: 'wx' });
    names.push(name);
  }
  return names;
}

// 置き場の中のファイルの本当の場所。決まった形の名前だけ受け付け、外に出るもの・無いものは null
export async function resolveUpload(dataDir, id, name) {
  if (!NAME_RE.test(id) || !UPLOAD_NAME_RE.test(name)) return null;
  try {
    const dirReal = await realpath(uploadDir(dataDir, id));
    const fileReal = await realpath(path.join(dirReal, name));
    if (!isInside(dirReal, fileReal) || fileReal === dirReal) return null;
    if (!(await stat(fileReal)).isFile()) return null;
    return fileReal;
  } catch {
    return null;
  }
}

// PM に渡す文：後ろに画像の絶対の場所を 1 行ずつ付ける
export function withImages(text, paths) {
  if (!paths.length) return text;
  const body = text || '（文章はなく、画像だけが送られました）';
  return `${body}\n\n添付の画像：\n${paths.join('\n')}\n\n上の画像を Read で読んで、内容を踏まえて答えてください。`;
}
