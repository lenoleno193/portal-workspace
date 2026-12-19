// 保存：APP_DATA_DIR の下の kakeibo.json だけを読み書きする。dataDir が無ければ、メモリの中だけ（テスト用）
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { sanitize } from './model.js';

export function createStore(dataDir) {
  const file = dataDir ? path.join(dataDir, 'kakeibo.json') : null;
  let items = null;
  let queue = Promise.resolve();

  async function load() {
    if (items) return items;
    items = [];
    if (file) {
      try {
        items = sanitize(JSON.parse(await readFile(file, 'utf8')).items);
      } catch (err) {
        if (err.code !== 'ENOENT') console.error('保存ファイルを読めませんでした：', err.message);
      }
    }
    return items;
  }

  return {
    read: async () => [...(await load())],
    // fn(items) が新しい配列（または { items, ... }）を返す。順番に 1 つずつ実行する
    update(fn) {
      const run = queue.then(async () => {
        const cur = await load();
        const out = fn([...cur]);
        const next = Array.isArray(out) ? out : out.items;
        if (file && next !== cur) {
          const tmp = `${file}.tmp`;
          await writeFile(tmp, JSON.stringify({ items: next }, null, 2), { mode: 0o600 });
          await rename(tmp, file);
        }
        items = next;
        return out;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
