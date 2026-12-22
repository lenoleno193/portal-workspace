// 写真の見比べ表示（設計書 6 節）。確認の画面とテンプレート登録で同じ見せ方を使う
// スマホは写真を上に固定、PC は左右に並べる。写真は枠の中で拡大・移動でき、ダブルタップで元に戻る
// 元の写真のファイルは書き換えない（見た目の変形だけ）。rotate は回転の角度（0・90・180・270）
import { esc } from './views.js';
import { normalizeRotate } from './reader.js';

// 写真の枠。src は写真の場所。rotateUrl があれば、回転のあと角度をそこへ送って記録に残す
export function photoViewer(src, alt, rotate = 0, rotateUrl = '') {
  const deg = normalizeRotate(rotate);
  const url = rotateUrl ? ` data-rotate-url="${esc(rotateUrl)}"` : '';
  return (
    `<div class="pv" data-size="large" data-rotate="${deg}"${url}>` +
    `<div class="pv-bar"><p class="sub">${esc(alt)}（広げて拡大・ダブルタップで元の大きさ）</p>` +
    `<button type="button" class="sec" data-size-set="large" aria-pressed="true">大</button>` +
    `<button type="button" class="sec" data-size-set="small" aria-pressed="false">小</button>` +
    `<button type="button" class="sec" data-rotate-step>回転</button></div>` +
    `<div class="pv-frame"><img class="pv-img" src="${esc(src)}" alt="${esc(alt)}" draggable="false"></div>` +
    `</div>`
  );
}

// 拡大・移動の計算。ずらし量は枠の外に出すぎない範囲に収める
export const clampPan = (pan, scale, size) => {
  const limit = (size * (scale - 1)) / 2 + size / 4;
  return Math.min(limit, Math.max(-limit, scale <= 1 ? 0 : pan));
};

// 画面の script。関数の中身をそのまま文字にして送る（テストでは同じ関数を直接呼べる）
export const PHOTO_JS = `
const clampPan = ${clampPan.toString()};
document.querySelectorAll('.pv').forEach((pv) => {
  const frame = pv.querySelector('.pv-frame');
  const img = pv.querySelector('.pv-img');
  let scale = 1, x = 0, y = 0;
  const apply = () => {
    const w = frame.clientWidth, h = frame.clientHeight;
    scale = Math.min(8, Math.max(1, scale));
    x = clampPan(x, scale, w);
    y = clampPan(y, scale, h);
    // 横向き（90・270）は、枠の縦横を入れ替えた大きさにして回すので、枠からはみ出さない
    const rotate = Number(pv.dataset.rotate) || 0;
    const turned = rotate === 90 || rotate === 270;
    img.style.width = (turned ? h : w) + 'px';
    img.style.height = (turned ? w : h) + 'px';
    img.style.left = (turned ? (w - h) / 2 : 0) + 'px';
    img.style.top = (turned ? (h - w) / 2 : 0) + 'px';
    img.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ') rotate(' + rotate + 'deg)';
    img.style.transformOrigin = '50% 50%';
  };
  const reset = () => { scale = 1; x = 0; y = 0; apply(); };
  pv.querySelectorAll('[data-size-set]').forEach((b) => b.addEventListener('click', () => {
    pv.dataset.size = b.dataset.sizeSet;
    pv.querySelectorAll('[data-size-set]').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
    apply();
  }));
  pv.querySelector('[data-rotate-step]').addEventListener('click', () => {
    const next = ((Number(pv.dataset.rotate) || 0) + 90) % 360;
    pv.dataset.rotate = String(next);
    reset();
    if (pv.dataset.rotateUrl) fetch(pv.dataset.rotateUrl + '?deg=' + next, { method: 'POST' });
  });
  const pts = new Map();
  let last = null, lastTap = 0;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  frame.addEventListener('pointerdown', (e) => {
    frame.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last = pts.size === 2 ? dist() : null;
    if (pts.size === 1) {
      const now = Date.now();
      if (now - lastTap < 300) { reset(); lastTap = 0; } else lastTap = now;
    }
  });
  frame.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    if (pts.size === 2) {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const d = dist();
      if (last) { scale *= d / last; apply(); }
      last = d;
    } else if (scale > 1) {
      x += e.clientX - p.x; y += e.clientY - p.y;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      apply();
    }
  });
  const up = (e) => { pts.delete(e.pointerId); last = null; };
  frame.addEventListener('pointerup', up);
  frame.addEventListener('pointercancel', up);
  frame.addEventListener('dblclick', reset);
  frame.addEventListener('wheel', (e) => { e.preventDefault(); scale *= e.deltaY < 0 ? 1.1 : 0.9; apply(); }, { passive: false });
  apply();
  window.addEventListener('resize', apply);
});
`;
