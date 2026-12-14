// パスワードを決める：端末でユーザー名とパスワードを聞いて auth.json を書く
import { saveAuth, authFilePath } from './auth.js';
import { defaultDataDir } from './app.js';

// 画面に出さずに 1 行読む
function askHidden(prompt) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let text = '';
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          stdout.write('\n');
          resolve(text);
          return;
        }
        if (ch === '\u0003') {
          stdout.write('\n中止しました。\n');
          process.exit(1);
        }
        if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1);
        else text += ch;
      }
    };
    stdin.on('data', onData);
  });
}

function askVisible(prompt) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(prompt);
    stdin.resume();
    stdin.setEncoding('utf8');
    stdin.once('data', (d) => {
      stdin.pause();
      resolve(String(d).replace(/[\r\n]+$/, ''));
    });
  });
}

async function main() {
  if (!process.stdin.isTTY) {
    console.error(
      '端末（キーボード）から実行してください。パスワードは引数や環境変数では受け取りません。',
    );
    process.exit(1);
  }
  const dataDir = process.env.PORTAL_DATA_DIR || defaultDataDir;
  const username = (await askVisible('ユーザー名：')).trim();
  if (!username) {
    console.error('ユーザー名が空です。');
    process.exit(1);
  }
  const password = await askHidden('パスワード（画面には出ません）：');
  if (password.length < 8) {
    console.error('パスワードは 8 文字以上にしてください。');
    process.exit(1);
  }
  const again = await askHidden('もう一度パスワード：');
  if (password !== again) {
    console.error('2 回の入力が一致しません。やり直してください。');
    process.exit(1);
  }
  await saveAuth(dataDir, username, password);
  console.log(`保存しました：${authFilePath(dataDir)}`);
  console.log('すでに動いているポータルがあれば、入り直すだけで新しいパスワードが使えます。');
}

main();
