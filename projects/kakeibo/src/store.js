// 保存：APP_DATA_DIR の下の kakeibo.json だけを読み書きする。dataDir が無ければ、メモリの中だけ（テスト用）
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { sanitize } from './model.js';

export function createStore(dataDir, options = {}) {
  const file = dataDir ? path.join(dataDir, 'kakeibo.json') : null;
  let items = null;
  let updatedAt = null;
  let queue = Promise.resolve();

  async function load() {
    if (items) return items;
    items = [];
    if (file) {
      try {
        const saved = JSON.parse(await readFile(file, 'utf8'));
        items = sanitize(saved.items);
        updatedAt = typeof saved.updatedAt === 'string' ? saved.updatedAt : null;
      } catch (err) {
        if (err.code !== 'ENOENT') console.error('保存ファイルを読めませんでした：', err.message);
      }
    }
    return items;
  }

  return {
    read: async () => [...(await load())],
    // データを最後に保存した日時（ISO の文字）。まだ保存が無ければ null
    lastSaved: async () => {
      await load();
      return updatedAt;
    },
    // fn(items) が新しい配列（または { items, ... }）を返す。順番に 1 つずつ実行する
    update(fn) {
      const run = queue.then(async () => {
        const cur = await load();
        const out = fn([...cur]);
        const next = Array.isArray(out) ? out : out.items;
        const stamp = next !== cur ? (options.now?.() ?? new Date()).toISOString() : updatedAt;
        if (file && next !== cur) {
          const tmp = `${file}.tmp`;
          await writeFile(tmp, JSON.stringify({ updatedAt: stamp, items: next }, null, 2), {
            mode: 0o600,
          });
          await rename(tmp, file);
        }
        items = next;
        updatedAt = stamp;
        return out;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
