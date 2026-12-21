// 手動のバックアップ：データベースと写真のフォルダを、コマンド 1 つで写す（設計書 9 節）
// 使い方：APP_DATA_DIR=<置き場> node backup.js <写し先のフォルダ>
//   写し先に health-backup-日時 のフォルダができ、中に health.db と photos/ が入る
// 元に戻す：APP_DATA_DIR=<空の置き場> node restore.js <health-backup-日時のフォルダ>
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE, PHOTO_DIR, openDb, hasAnyData } from './db.js';

const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const stampOf = (date) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
};

// データベース（VACUUM INTO で、動いていても整った 1 ファイルにする）と写真を写す。写した先のフォルダを返す
export function backup(dataDir, destRoot, now = new Date()) {
  if (!destRoot) throw new Error('写し先のフォルダを指定してください');
  if (inside(destRoot, dataDir)) {
    throw new Error(
      '写し先は、データの置き場の外にしてください（置き場の中では、置き場ごと失われるため）',
    );
  }
  const source = path.join(dataDir, DB_FILE);
  if (!existsSync(source)) throw new Error('データベースが見つかりません');
  let out = path.join(destRoot, `health-backup-${stampOf(now)}`);
  for (let n = 2; existsSync(out); n++) {
    out = path.join(destRoot, `health-backup-${stampOf(now)}-${n}`);
  }
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(source);
  try {
    db.exec(`VACUUM INTO '${path.join(out, DB_FILE).replaceAll("'", "''")}'`);
  } finally {
    db.close();
  }
  const photos = path.join(dataDir, PHOTO_DIR);
  if (existsSync(photos)) cpSync(photos, path.join(out, PHOTO_DIR), { recursive: true });
  else mkdirSync(path.join(out, PHOTO_DIR), { mode: 0o700 });
  return out;
}

// 写したものから、置き場に戻す。置き場にデータがあるときは、上書きしないで断る
export function restore(backupDir, dataDir) {
  const source = path.join(backupDir, DB_FILE);
  if (!existsSync(source)) throw new Error('バックアップのフォルダに health.db がありません');
  if (existsSync(path.join(dataDir, DB_FILE))) {
    const db = openDb(dataDir);
    const busy = hasAnyData(db);
    db.close();
    if (busy)
      throw new Error('置き場にデータがあるので、戻しません（空の置き場を指定してください）');
  }
  const check = new DatabaseSync(source);
  try {
    const r = check.prepare('PRAGMA integrity_check').get();
    if (r.integrity_check !== 'ok') throw new Error('バックアップのデータベースが壊れています');
  } finally {
    check.close();
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  cpSync(source, path.join(dataDir, DB_FILE));
  const photos = path.join(backupDir, PHOTO_DIR);
  if (existsSync(photos)) cpSync(photos, path.join(dataDir, PHOTO_DIR), { recursive: true });
  return readdirSync(path.join(dataDir, PHOTO_DIR)).length;
}

// コマンドとして動かしたとき
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dataDir = process.env.APP_DATA_DIR;
  if (!dataDir) {
    console.error('APP_DATA_DIR（データの置き場）を指定してください');
    process.exit(1);
  }
  try {
    console.log(`バックアップしました：${backup(dataDir, process.argv[2])}`);
  } catch (err) {
    console.error(`バックアップできませんでした：${err.message}`);
    process.exit(1);
  }
}
