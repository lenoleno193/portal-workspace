// 保存：APP_DATA_DIR の下の kakeibo.json だけを読み書きする。dataDir が無ければ、メモリの中だけ（テスト用）
// 形：{ updatedAt, people: [{id, name}], items: [...] }。人が無い古い形は、読むときに「わが家」へ移す
import { copyFile, readFile, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { LEGACY_PERSON_NAME, sanitize, sanitizePeople } from './model.js';

export const BACKUP_NAME = 'kakeibo.before-people.json';

export function createStore(dataDir, options = {}) {
  const file = dataDir ? path.join(dataDir, 'kakeibo.json') : null;
  let state = null;
  let updatedAt = null;
  let queue = Promise.resolve();

  async function write(next, stamp) {
    if (!file) return;
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify({ updatedAt: stamp, ...next }, null, 2), { mode: 0o600 });
    await rename(tmp, file);
  }

  async function load() {
    if (state) return state;
    state = { people: [], items: [] };
    if (!file) return state;
    let saved;
    try {
      saved = JSON.parse(await readFile(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('保存ファイルを読めませんでした：', err.message);
      return state;
    }
    updatedAt = typeof saved.updatedAt === 'string' ? saved.updatedAt : null;
    const items = sanitize(saved.items);
    if (Array.isArray(saved.people)) {
      const people = sanitizePeople(saved.people);
      // 持ち主のいない項目は、最初の人へ（人がいなければ読み飛ばす）
      const first = people[0]?.id;
      const known = new Set(people.map((p) => p.id));
      state = {
        people,
        items: items.flatMap((it) => {
          if (known.has(it.personId)) return [it];
          return first ? [{ ...it, personId: first, parentId: null }] : [];
        }),
      };
      return state;
    }
    // 人が無い形：元は消さず、書き直す前に写しを残してから、「わが家」に全部入れる
    const person = { id: randomUUID(), name: LEGACY_PERSON_NAME };
    state = { people: [person], items: items.map((it) => ({ ...it, personId: person.id })) };
    await copyFile(file, path.join(dataDir, BACKUP_NAME));
    await write(state, updatedAt);
    return state;
  }

  return {
    read: async () => {
      const cur = await load();
      return { people: [...cur.people], items: [...cur.items] };
    },
    // データを最後に保存した日時（ISO の文字）。まだ保存が無ければ null
    lastSaved: async () => {
      await load();
      return updatedAt;
    },
    // fn({ people, items }) が { people, items, ...そのほか } を返す。順番に 1 つずつ実行する。
    // 戻り値はそのまま返す
    update(fn) {
      const run = queue.then(async () => {
        const cur = await load();
        const out = fn({ people: [...cur.people], items: [...cur.items] });
        const next = { people: out.people, items: out.items };
        const stamp = (options.now?.() ?? new Date()).toISOString();
        await write(next, stamp);
        state = next;
        updatedAt = stamp;
        return out;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
