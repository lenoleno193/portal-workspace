// 画像のアップロード口と、写真の表示。読み取りは reader.js（非対話モードの Claude）を使う
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { readBody, detectImageType, IMAGE_MIME, MAX_IMAGE_BYTES } from './http-util.js';
import {
  createPending,
  savePending,
  loadPending,
  pendingImagePath,
  isPendingId,
} from './pending.js';
import { PHOTO_DIR } from './db.js';

// 画面のボタンが動かす小さな script（画像を 1 枚ずつ送り、読み取りの結果を待つ）
export const UPLOAD_JS = `
const form = document.getElementById('upload-form');
if (form) {
  const status = document.getElementById('upload-status');
  const purpose = form.dataset.purpose || 'upload';
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const files = Array.from(form.querySelector('input[type=file]').files);
    if (files.length === 0) return;
    form.querySelector('button').disabled = true;
    const ids = [];
    for (const file of files) {
      const li = document.createElement('li');
      li.textContent = file.name + '：読み取り中…';
      status.appendChild(li);
      try {
        const res = await fetch('/api/pending?purpose=' + purpose, {
          method: 'POST',
          headers: { 'X-File-Name': encodeURIComponent(file.name) },
          body: file,
        });
        const data = await res.json();
        li.textContent = file.name + '：' + (data.ok ? '読み取りました' : data.error);
        if (data.id) ids.push(data.id);
      } catch {
        li.textContent = file.name + '：送れませんでした';
      }
    }
    if (ids.length === 0) {
      form.querySelector('button').disabled = false;
    } else if (purpose === 'template') {
      location.href = '/templates/new/' + ids[0];
    } else {
      location.href = '/uploads';
    }
  });
}
`;

const send = (status, json) => ({ status, json });

export function uploadRoutes(ctx) {
  return [
    {
      method: 'GET',
      re: /^\/upload\.js$/,
      handler: async () => ({ file: UPLOAD_JS, type: 'text/javascript; charset=utf-8' }),
    },
    {
      // 画像 1 枚を受け取って、読み取る（画像の中身をそのまま本文に入れて送る）
      method: 'POST',
      re: /^\/api\/pending$/,
      handler: async (req, _res, { url }) => {
        const bytes = await readBody(req, MAX_IMAGE_BYTES);
        if (bytes === null)
          return send(413, { ok: false, error: '画像が大きすぎます（20MB まで）' });
        const ext = detectImageType(bytes);
        if (!ext) {
          return send(400, { ok: false, error: '画像（JPEG・PNG・WebP・GIF）を選んでください' });
        }
        let name = '';
        try {
          name = decodeURIComponent(String(req.headers['x-file-name'] ?? ''));
        } catch {
          name = '';
        }
        const rec = createPending(ctx.dataDir, {
          bytes,
          ext,
          originalName: path.basename(name),
          purpose: url.searchParams.get('purpose'),
          now: ctx.now(),
        });
        const result = await ctx.readImage(pendingImagePath(ctx.dataDir, rec));
        if (result.ok) rec.read = result;
        else rec.error = result.error;
        savePending(ctx.dataDir, rec);
        return send(200, { ok: result.ok, id: rec.id, error: result.ok ? '' : result.error });
      },
    },
    {
      // 保存前の画像
      method: 'GET',
      re: /^\/pending\/([a-f0-9]{16})\/photo$/,
      handler: async (_req, _res, { match }) => {
        const rec = isPendingId(match[1]) ? loadPending(ctx.dataDir, match[1]) : null;
        if (!rec) return { status: 404, text: 'Not Found' };
        return imageResult(pendingImagePath(ctx.dataDir, rec));
      },
    },
    {
      // 保存した画像（予約・医療費・採血から「元の画像」として開く）
      method: 'GET',
      re: /^\/photos\/(\d+)$/,
      handler: async (_req, _res, { match }) => {
        const db = ctx.openDb();
        let row;
        try {
          row = db.prepare('SELECT file FROM images WHERE id = ?').get(Number(match[1]));
        } finally {
          db.close();
        }
        if (!row || !/^[\w.-]+$/.test(row.file)) return { status: 404, text: 'Not Found' };
        return imageResult(path.join(ctx.dataDir, PHOTO_DIR, row.file));
      },
    },
  ];
}

function imageResult(file) {
  const type = IMAGE_MIME[path.extname(file).slice(1)];
  if (!type) return { status: 404, text: 'Not Found' };
  try {
    return { file: readFileSync(file), type };
  } catch {
    return { status: 404, text: 'Not Found' };
  }
}
