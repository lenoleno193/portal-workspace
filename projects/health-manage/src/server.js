// アプリを起動する。番号は PORT、データの置き場は APP_DATA_DIR（この下だけに置く）
import { readFileSync } from 'node:fs';
import { createAppServer, ensureDataDir } from './app.js';
import { openDb } from './db.js';
import { seedIfTrial } from './seed.js';

const port = Number(process.env.PORT) || 3000;
const dataDir = process.env.APP_DATA_DIR;
if (!dataDir) {
  console.error('APP_DATA_DIR（データの置き場）を指定してください');
  process.exit(1);
}

let title = 'アプリ';
try {
  const info = JSON.parse(readFileSync(new URL('./app-info.json', import.meta.url), 'utf8'));
  if (typeof info.title === 'string' && info.title.trim()) title = info.title.trim();
} catch {
  // 表示名が無ければ既定のまま
}

await ensureDataDir(dataDir);
openDb(dataDir).close(); // 表と写真のフォルダが無ければ作る
seedIfTrial(dataDir); // 作り物は試作（APP_SEED_SAMPLE=1）のときだけ。本番では入れない
const server = createAppServer({
  title,
  dataDir,
  portalUrl: process.env.PORTAL_URL,
  portalPort: process.env.PORTAL_PORT,
  cookieName: process.env.PORTAL_COOKIE,
});
server.listen(port, '0.0.0.0', () => {
  console.log(`${title}：ポート ${port} で起動しました`);
});
