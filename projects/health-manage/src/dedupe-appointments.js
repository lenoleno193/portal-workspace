// 予約の重複を 1 件にまとめる。同じ日付・時刻・出し手・診療科の予約を、いちばん新しい 1 件にする
// 既定は件数を出すだけ。--yes のときだけ、写しを取ってからまとめる
// 使い方：APP_DATA_DIR=<置き場> node dedupe-appointments.js [--yes] [--backup-to <写し先>]
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from './db.js';
import { backup } from './backup.js';
import { findDuplicateAppointments, mergeDuplicateAppointments } from './store.js';

export function run(dataDir, { yes = false, backupTo, now = new Date() } = {}) {
  const file = path.join(dataDir, DB_FILE);
  if (!existsSync(file)) throw new Error('データベースが見つかりません');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 10000');
  db.exec('PRAGMA foreign_keys = ON');
  const lines = [];
  try {
    const groups = findDuplicateAppointments(db);
    const extra = groups.reduce((sum, g) => sum + g.extra, 0);
    for (const g of groups) lines.push(`  ${g.date} ${g.time} ${g.department}：${g.extra + 1} 件`);
    if (!yes) {
      lines.unshift(
        `重複している予約：${groups.length} 組、まとめると ${extra} 件減ります（まだ変えていません。まとめるときは --yes をつけます）`,
      );
      return lines;
    }
    let removed = 0;
    if (extra > 0) {
      const abs = path.resolve(dataDir);
      const root = backupTo ?? path.join(path.dirname(abs), `${path.basename(abs)}-backup`);
      lines.unshift(`まとめる前の写しを取りました：${backup(dataDir, root, now)}`);
      removed = mergeDuplicateAppointments(db);
    }
    lines.unshift(`重複している予約：${groups.length} 組、${removed} 件をまとめました`);
  } finally {
    db.close();
  }
  return lines;
}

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
    console.error(`まとめられませんでした：${err.message}`);
    process.exit(1);
  }
}
