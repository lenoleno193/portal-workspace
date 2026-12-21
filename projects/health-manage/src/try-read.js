// 試し用：画像 1 枚以上を読み取り、結果を画面（標準出力）に出す。ファイルには保存しない
// 使い方：node try-read.js <画像のパス>...
import { readImage } from './reader.js';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('使い方：node try-read.js <画像のパス>...');
  process.exit(1);
}
for (const file of files) {
  const r = await readImage(file);
  console.log(JSON.stringify({ file: file.split('/').pop(), ...r }, null, 2));
}
