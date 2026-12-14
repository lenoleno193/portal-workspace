// JSON ファイルの保存。同じファイルへの書き込みは順番待ちにして、同時には書かない
import { writeFile, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

const queues = new Map(); // ファイル → 直前の書き込み

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 一時ファイルに書いてから置き換える（途中で止まっても壊れない）
// Windows は置き換えの瞬間に EPERM / EBUSY になることがあるので、少し待ってやり直す
async function writeOnce(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
    for (let i = 0; ; i++) {
      try {
        await rename(tmp, file);
        return;
      } catch (err) {
        if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
        await sleep(20 * (i + 1));
      }
    }
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

export function writeJson(file, data) {
  const text = JSON.stringify(data, null, 2);
  const prev = queues.get(file) ?? Promise.resolve();
  const job = prev.then(() => writeOnce(file, text));
  const tail = job.catch(() => {});
  queues.set(file, tail);
  tail.then(() => {
    if (queues.get(file) === tail) queues.delete(file);
  });
  return job;
}
