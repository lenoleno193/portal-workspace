// PM との会話の保存。プロジェクトごとに 1 つ：PORTAL_DATA_DIR/chats/<名前>.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NAME_RE } from './projects.js';
import { writeJson } from './store.js';

function chatFile(dataDir, name) {
  if (!NAME_RE.test(name)) throw new Error('名前が正しくありません');
  return path.join(dataDir, 'chats', `${name}.json`);
}

export async function loadChat(dataDir, name) {
  try {
    const data = JSON.parse(await readFile(chatFile(dataDir, name), 'utf8'));
    return {
      sessionId: typeof data.sessionId === 'string' ? data.sessionId : null,
      messages: Array.isArray(data.messages) ? data.messages : [],
      // まだ PM に伝えていない「作る種類が決まった」印（'web' か 'android'）
      pendingKind:
        data.pendingKind === 'web' || data.pendingKind === 'android' ? data.pendingKind : null,
    };
  } catch {
    return { sessionId: null, messages: [], pendingKind: null };
  }
}

// 書き込みは store.js の順番待ちを通す（同じファイルへ同時に書かない）
export function saveChat(dataDir, name, chat) {
  return writeJson(chatFile(dataDir, name), chat);
}
