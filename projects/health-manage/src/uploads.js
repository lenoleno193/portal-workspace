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
import { PHOTO_JS } from './photoview.js';

// 画面のボタンが動かす小さな script（「画像選択」で選び終えたら、そのまま 1 枚ずつ送って読み取る）
export const UPLOAD_JS = `
const form = document.getElementById('upload-form');
if (form) {
  const MAX = ${MAX_IMAGE_BYTES};
  const input = form.querySelector('input[type=file]');
  const button = form.querySelector('button');
  const status = document.getElementById('upload-status');
  const count = document.getElementById('upload-count');
  const purpose = form.dataset.purpose || 'upload';
  button.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const files = Array.from(input.files);
    input.value = '';
    if (files.length === 0) return;
    button.disabled = true;
    status.textContent = '';
    count.textContent = files.length + ' 枚';
    const items = files.map((file) => {
      const li = document.createElement('li');
      const note = document.createElement('div');
      let problem = '';
      if (!file.type.startsWith('image/')) problem = '画像ではありません';
      else if (file.size > MAX) problem = '大きすぎます（20MB まで）';
      if (!problem) {
        const img = document.createElement('img');
        img.src = URL.createObjectURL(file);
        img.alt = file.name;
        li.appendChild(img);
      }
      li.appendChild(note);
      note.textContent = file.name + '：' + (problem || '待っています');
      if (problem) note.className = 'err';
      status.appendChild(li);
      return { file, note, problem };
    });
    const ids = [];
    for (const { file, note, problem } of items) {
      if (problem) continue;
      note.textContent = file.name + '：アップロード中・読み取り中…';
      try {
        const res = await fetch('/api/pending?purpose=' + purpose, {
          method: 'POST',
          headers: { 'X-File-Name': encodeURIComponent(file.name) },
          body: file,
        });
        const data = await res.json();
        note.textContent = file.name + '：' + (data.ok ? '読み取りました' : data.error);
        if (!data.ok) note.className = 'err';
        if (data.id) ids.push(data.id);
      } catch {
        note.textContent = file.name + '：送れませんでした';
        note.className = 'err';
      }
    }
    if (ids.length === 0) {
      button.disabled = false;
    } else if (purpose === 'template') {
      location.href = '/templates/new/' + ids[0];
    } else {
      location.href = '/uploads';
    }
  });
}
`;

// 画像を選ぶ部分。ボタンは「画像選択」の 1 つだけ（標準のファイル選択は隠して、ボタンから開く）
export function uploadPicker(purpose) {
  const multiple = purpose === 'upload' ? ' multiple' : '';
  return (
    `<form id="upload-form" data-purpose="${purpose}" class="pick">` +
    `<input type="file" accept="image/*"${multiple} hidden aria-label="画像選択">` +
    `<button type="button">画像選択</button><span id="upload-count" class="sub"></span></form>` +
    `<ul id="upload-status" class="thumbs"></ul>`
  );
}

const send = (status, json) => ({ status, json });

export function uploadRoutes(ctx) {
  return [
    {
      method: 'GET',
      re: /^\/upload\.js$/,
      handler: async () => ({ file: UPLOAD_JS, type: 'text/javascript; charset=utf-8' }),
    },
    {
      method: 'GET',
      re: /^\/photo\.js$/,
      handler: async () => ({ file: PHOTO_JS, type: 'text/javascript; charset=utf-8' }),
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
