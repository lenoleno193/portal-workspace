// 要望の保存と状態。プロジェクトごとに 1 つ：PORTAL_DATA_DIR/wishes/<名前>.json
// 状態：ためた → 作っている → 確認待ち → 済（失敗・やめたときは「ためた」に戻る）
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NAME_RE } from './projects.js';
import { writeJson } from './store.js';

export const WISH_STATES = {
  saved: 'ためた',
  making: '作っている',
  waiting: '確認待ち',
  done: '済',
};
export const MAX_WISH_TEXT = 500;
export const MAX_PM_WISH_TEXT = 2000;
const MAX_WISHES_PER_REPLY = 3;

// PM の返事の「要望」の塊：[要望]（本文）[/要望]
const BLOCK_RE = /\[要望\]\s*([\s\S]*?)\s*\[\/要望\]/g;

// 戻り値：{ text: 塊を除いた返事, wishes: [本文, ...] }
export function splitWishes(reply) {
  const wishes = [];
  const text = String(reply ?? '')
    .replace(BLOCK_RE, (_all, body) => {
      const t = body.trim();
      if (t && wishes.length < MAX_WISHES_PER_REPLY) wishes.push(t.slice(0, MAX_WISH_TEXT));
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, wishes };
}

// 選んだ要望を、直す担当への 1 つの指示にする
export function buildBatchInstruction(wishes) {
  const lines = wishes.map((w, i) => `${i + 1}. ${w.text}`);
  return `要望 ${wishes.length} 件をまとめて直す\n\n${lines.join('\n')}`;
}

// 作業の状態に合わせた、要望の状態。null なら変えない
export function wishStateFor(taskState) {
  if (taskState === 'done') return 'done';
  if (taskState === 'failed' || taskState === 'cancelled') return 'saved';
  if (taskState === 'trial') return 'waiting';
  return 'making';
}

function wishFile(dataDir, name) {
  if (!NAME_RE.test(name)) throw new Error('名前が正しくありません');
  return path.join(dataDir, 'wishes', `${name}.json`);
}

export async function loadWishes(dataDir, name) {
  try {
    const data = JSON.parse(await readFile(wishFile(dataDir, name), 'utf8'));
    return Array.isArray(data.wishes) ? data.wishes : [];
  } catch {
    return [];
  }
}

// 読んで・直して・書くを 1 つずつ順番に行う（同時の更新で上書きし合わないように）
const queues = new Map(); // ファイル → 直前の更新

function update(dataDir, name, fn) {
  const file = wishFile(dataDir, name);
  const run = async () => {
    const wishes = await loadWishes(dataDir, name);
    const result = fn(wishes);
    await writeJson(file, { wishes });
    return result;
  };
  const job = (queues.get(file) ?? Promise.resolve()).then(run);
  const tail = job.catch(() => {});
  queues.set(file, tail);
  tail.then(() => {
    if (queues.get(file) === tail) queues.delete(file);
  });
  return job;
}

// 足す。source は 'direct'（直接）か 'pm'。戻り値：{ ok: true, wish } か { ok: false, error }
// PM の札から足す要望は、依頼の札と同じ 2000 文字まで
export function addWish(dataDir, name, { text, source = 'direct', now = Date.now() }) {
  const body = String(text ?? '').trim();
  const max = source === 'pm' ? MAX_PM_WISH_TEXT : MAX_WISH_TEXT;
  if (!body) return Promise.resolve({ ok: false, error: '要望を書いてください' });
  if (body.length > max) {
    return Promise.resolve({
      ok: false,
      error: `長すぎます（${max} 文字までです）`,
    });
  }
  return update(dataDir, name, (wishes) => {
    const wish = {
      id: `w${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      text: body,
      source: source === 'pm' ? 'pm' : 'direct',
      state: 'saved',
      taskId: null,
      createdAt: now,
      doneAt: null,
    };
    wishes.push(wish);
    return { ok: true, wish };
  });
}

// 消せるのは「ためた」だけ。戻り値：消したかどうか
export function removeWish(dataDir, name, id) {
  return update(dataDir, name, (wishes) => {
    const i = wishes.findIndex((w) => w.id === id && w.state === 'saved');
    if (i < 0) return false;
    wishes.splice(i, 1);
    return true;
  });
}

// 「ためた」の中から、選んだ番号のものを取り出す（ためた順）
export async function pickSaved(dataDir, name, ids) {
  const want = new Set(ids);
  return (await loadWishes(dataDir, name)).filter((w) => w.state === 'saved' && want.has(w.id));
}

// 作業を始めたので、選んだ要望を「作っている」にする
export function markMaking(dataDir, name, ids, taskId) {
  const want = new Set(ids);
  return update(dataDir, name, (wishes) => {
    for (const w of wishes) {
      if (w.state === 'saved' && want.has(w.id)) {
        w.state = 'making';
        w.taskId = taskId;
      }
    }
  });
}

// 作業の状態が変わったので、その作業の要望を合わせる
export async function applyTaskState(dataDir, task, now = Date.now()) {
  const state = wishStateFor(task.state);
  const mine = (await loadWishes(dataDir, task.project)).some((w) => w.taskId === task.id);
  if (!mine) return;
  await update(dataDir, task.project, (wishes) => {
    for (const w of wishes) {
      if (w.taskId !== task.id) continue;
      w.state = state;
      if (state === 'saved') w.taskId = null;
      w.doneAt = state === 'done' ? (task.finishedAt ?? now) : null;
    }
  });
}
