// バックアップから戻す：APP_DATA_DIR=<空の置き場> node restore.js <health-backup-日時のフォルダ>
import { restore } from './backup.js';

const dataDir = process.env.APP_DATA_DIR;
if (!dataDir || !process.argv[2]) {
  console.error('使い方：APP_DATA_DIR=<空の置き場> node restore.js <バックアップのフォルダ>');
  process.exit(1);
}
try {
  const photos = restore(process.argv[2], dataDir);
  console.log(`戻しました（写真 ${photos} 枚）：${dataDir}`);
} catch (err) {
  console.error(`戻せませんでした：${err.message}`);
  process.exit(1);
}
