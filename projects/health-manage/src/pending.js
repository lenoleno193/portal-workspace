// 保存前の画像（読み取り中・確認待ち）。APP_DATA_DIR/pending の下に、画像と記録（JSON）を 1 組ずつ置く
import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  renameSync,
  existsSync,
} from 'node:fs';
import path from 'node:path';

export const PENDING_DIR = 'pending';
const ID_RE = /^[a-f0-9]{16}$/;

export const isPendingId = (id) => ID_RE.test(String(id));
const dirOf = (dataDir) => path.join(dataDir, PENDING_DIR);

// 画像を置いて、記録を作る。{ id, ... }
export function createPending(dataDir, { bytes, ext, originalName, purpose, now }) {
  const dir = dirOf(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomBytes(8).toString('hex');
  const file = `${id}.${ext}`;
  writeFileSync(path.join(dir, file), bytes, { mode: 0o600 });
  const rec = {
    id,
    file,
    originalName: String(originalName ?? '').slice(0, 100),
    purpose: purpose === 'template' ? 'template' : 'upload',
    uploadedAt: new Date(now ?? Date.now()).toISOString(),
    read: null,
    error: '',
    wizard: null,
  };
  savePending(dataDir, rec);
  return rec;
}

export function savePending(dataDir, rec) {
  writeFileSync(path.join(dirOf(dataDir), `${rec.id}.json`), JSON.stringify(rec), { mode: 0o600 });
}

export function loadPending(dataDir, id) {
  if (!isPendingId(id)) return null;
  try {
    return JSON.parse(readFileSync(path.join(dirOf(dataDir), `${id}.json`), 'utf8'));
  } catch {
    return null;
  }
}

// アップロードした順（古い順）
export function listPending(dataDir, purpose = 'upload') {
  let names;
  try {
    names = readdirSync(dirOf(dataDir));
  } catch {
    return [];
  }
  return names
    .filter((n) => /^[a-f0-9]{16}\.json$/.test(n))
    .map((n) => loadPending(dataDir, n.slice(0, -5)))
    .filter((r) => r && r.purpose === purpose)
    .sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt) || a.id.localeCompare(b.id));
}

export const pendingImagePath = (dataDir, rec) => path.join(dirOf(dataDir), rec.file);

export function deletePending(dataDir, rec) {
  rmSync(pendingImagePath(dataDir, rec), { force: true });
  rmSync(path.join(dirOf(dataDir), `${rec.id}.json`), { force: true });
}

// 保存が決まった画像を、写真のフォルダへ移す。移した先のファイル名を返す
export function movePendingImage(dataDir, rec, photoDir) {
  const from = pendingImagePath(dataDir, rec);
  if (!existsSync(from)) throw new Error('画像が見つかりません');
  const name = `${randomBytes(8).toString('hex')}${path.extname(rec.file)}`;
  renameSync(from, path.join(dataDir, photoDir, name));
  return name;
}
