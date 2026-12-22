// 読み取りの順番待ち。保存前の画像を、古い順に 1 枚ずつ読み取る（同時に動かすのは 1 つだけ）
// ブラウザとは関係なく、サーバーが裏で続ける。起動のときも kick() で、読み取っていない画像を続きから読む
import { existsSync } from 'node:fs';
import { listPending, loadPending, savePending, pendingImagePath } from './pending.js';

export function createReadQueue({ dataDir, readImage }) {
  let running = null;
  let current = null;

  const waiting = () =>
    ['upload', 'template']
      .flatMap((p) => listPending(dataDir, p))
      .filter((r) => !r.read && !r.error)
      .sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt) || a.id.localeCompare(b.id));

  async function loop() {
    for (let rec = waiting()[0]; rec; rec = waiting()[0]) {
      current = rec.id;
      let result;
      try {
        result = await readImage(pendingImagePath(dataDir, rec));
      } catch (err) {
        result = { ok: false, error: String(err?.message ?? err) };
      }
      current = null;
      // 読んでいる間に削除されていたら、結果は捨てる
      const latest = loadPending(dataDir, rec.id);
      if (!latest || !existsSync(pendingImagePath(dataDir, latest))) continue;
      if (result?.ok) latest.read = result;
      else latest.error = result?.error || '読み取れませんでした';
      savePending(dataDir, latest);
    }
  }

  return {
    // 読み取りを始める（すでに動いていれば、そのまま続きを読む）
    kick() {
      if (!running) {
        running = loop().finally(() => {
          running = null;
          current = null;
        });
      }
      return running;
    },
    // 今読んでいる画像の id
    get current() {
      return current;
    },
    // 順番待ちが全部終わるまで待つ（テスト用）
    async idle() {
      while (running) await running;
    },
  };
}

// 1 枚ごとの状態：待ち・読み取り中・読み取り済み・失敗
export function pendingStatus(rec, currentId) {
  if (rec.error) return '失敗';
  if (rec.read) return '読み取り済み';
  return rec.id === currentId ? '読み取り中' : '待ち';
}
