// PM との会話の保存。プロジェクトごとに 1 つ：PORTAL_DATA_DIR/chats/<名前>.json
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { NAME_RE } from './projects.js';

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
    };
  } catch {
    return { sessionId: null, messages: [] };
  }
}

// 一時ファイルに書いてから置き換える（途中で止まっても壊れない）
export async function saveChat(dataDir, name, chat) {
  const file = chatFile(dataDir, name);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(chat, null, 2), { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
