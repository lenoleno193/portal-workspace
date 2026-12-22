// 初期化：データベースの中身（表は残す）、保存前の画像（pending）、保存した写真（photos）をすべて消す
// 既定は、消す予定の件数を出すだけ。--yes のときだけ、写しを取ってから消す
// 使い方：APP_DATA_DIR=<置き場> node reset.js [--yes] [--backup-to <写し先>]
// アプリは動いたままでよい（消すのは 1 つのトランザクション。ほかの書き込みがあれば待ってから行う）
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE, PHOTO_DIR } from './db.js';
import { PENDING_DIR } from './pending.js';
import { backup } from './backup.js';

// 子から先に消す順（外部キーのため）
const DELETE_ORDER = [
  'medicines',
  'lab_results',
  'fees',
  'appointments',
  'images',
  'templates',
  'providers',
  'lab_items',
  'visits',
];

const openExisting = (file) => {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 10000');
  db.exec('PRAGMA foreign_keys = ON');
  return db;
};

const filesIn = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

// 消す予定の件数（何も変えない）
export function summarize(dataDir, db) {
  const counts = Object.fromEntries(
    DELETE_ORDER.map((t) => [t, db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c]),
  );
  return {
    ...counts,
    [PENDING_DIR]: filesIn(path.join(dataDir, PENDING_DIR)).length,
    [PHOTO_DIR]: filesIn(path.join(dataDir, PHOTO_DIR)).length,
  };
}

// 消す。データベースは 1 つのトランザクション。失敗したら元に戻して例外を投げる
export function resetData(dataDir, db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of DELETE_ORDER) db.exec(`DELETE FROM ${t}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  // フォルダは残し、中身だけ消す
  for (const dir of [PENDING_DIR, PHOTO_DIR]) {
    const full = path.join(dataDir, dir);
    for (const name of filesIn(full)) {
      rmSync(path.join(full, name), { recursive: true, force: true });
    }
  }
}

// 実行本体。yes でないときは件数だけ（何も変えない）
export function run(dataDir, { yes = false, backupTo, now = new Date() } = {}) {
  const file = path.join(dataDir, DB_FILE);
  if (!existsSync(file)) throw new Error('データベースが見つかりません');
  const lines = [
    yes ? '消す対象：' : '消す予定（まだ消していません。消すときは --yes をつけます）：',
  ];
  const db = openExisting(file);
  try {
    for (const [k, v] of Object.entries(summarize(dataDir, db))) lines.push(`  ${k}：${v}`);
    if (!yes) return lines;

    const abs = path.resolve(dataDir);
    const root = backupTo ?? path.join(path.dirname(abs), `${path.basename(abs)}-backup`);
    // 写しが取れなければ、ここで例外になり消さない
    lines.push(`消す前の写しを取りました：${backup(dataDir, root, now)}`);
    resetData(dataDir, db);
  } finally {
    db.close();
  }
  lines.push('初期化しました（アプリは動いたままで構いません。画面を開き直すと空になっています）');
  return lines;
}

// コマンドとして動かしたとき
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dataDir = process.env.APP_DATA_DIR;
  if (!dataDir) {
    console.error('APP_DATA_DIR（データの置き場）を指定してください');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const at = args.indexOf('--backup-to');
  try {
    const options = { yes: args.includes('--yes'), backupTo: at >= 0 ? args[at + 1] : undefined };
    console.log(run(dataDir, options).join('\n'));
  } catch (err) {
    console.error(`初期化できませんでした：${err.message}`);
    if (/locked|busy/i.test(err.message)) {
      console.error('アプリを止めてから、もう一度動かしてください');
    }
    process.exit(1);
  }
}
