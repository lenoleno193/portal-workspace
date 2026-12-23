// 画面の枠（メニューつき）と、画面で使う小さな部品
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const SCREENS = [
  { path: '/', name: 'ホーム' },
  { path: '/appointments', name: '予約' },
  { path: '/labs', name: '採血' },
  { path: '/medicines', name: '薬' },
  { path: '/costs', name: '医療費' },
  { path: '/uploads', name: '画像アップロード' },
  { path: '/templates', name: 'テンプレート' },
];

const CSS = `
body { margin: 0; font-family: sans-serif; line-height: 1.7; color: #222; background: #f6f7f9; }
main { max-width: 640px; margin: 0 auto; padding: 24px 16px 96px; }
h1 { font-size: 1.4rem; }
h2 { font-size: 1.1rem; margin: 20px 0 8px; }
.card { background: #fff; border-radius: 8px; padding: 12px 16px; margin: 10px 0; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15); }
.card.warn { background: #fef3e2; border: 1px solid #b45309; }
.card.ok { background: #e3f4ee; }
.sub { color: #52606d; font-size: 0.85rem; }
.med summary { cursor: pointer; line-height: 1.7; }
.med-body { margin-top: 8px; border-top: 1px solid #d9e2ec; font-size: 1rem; line-height: 1.8; }
.med-body h3 { font-size: 0.9rem; color: #52606d; margin: 12px 0 2px; }
.med-body p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.medview .vr { position: absolute; opacity: 0; pointer-events: none; }
.medview .full { display: none; }
.medview .vsw { margin: 0 0 8px; padding: 8px 0; position: sticky; top: 0; z-index: 4; background: #f6f7f9; }
.med[open] > summary { position: sticky; top: 56px; z-index: 3; background: #fff; border-radius: 8px; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); }
.stick { position: sticky; top: 0; z-index: 4; background: #f6f7f9; padding-bottom: 2px; }
.stick > p, .stick > .card { margin-top: 4px; margin-bottom: 4px; }
.sect > h2 { position: sticky; top: 0; z-index: 3; background: #f6f7f9; margin: 0; padding: 12px 0 6px; }
.listhead { position: sticky; top: 0; z-index: 3; display: flex; justify-content: space-between; padding: 6px 16px; background: #e4e7eb; border-radius: 8px; font-size: 0.85rem; color: #52606d; }
table.fixhead th { position: sticky; top: 0; z-index: 2; background: #fff; box-shadow: 0 1px 0 #cbd2d9; }
.medview .vsw label { display: inline-block; margin: 0 8px 0 0; padding: 6px 16px; border-radius: 8px; background: #e4e7eb; color: #222; font-size: 1rem; cursor: pointer; }
#view-sum:checked ~ .vsw label[for=view-sum], #view-full:checked ~ .vsw label[for=view-full] { background: #1f7a5c; color: #fff; }
#view-sum:focus-visible ~ .vsw label[for=view-sum], #view-full:focus-visible ~ .vsw label[for=view-full] { outline: 2px solid #1f7a5c; outline-offset: 2px; }
#view-full:checked ~ .med .sum { display: none; }
#view-full:checked ~ .med .full { display: block; }
.busy { display: inline-flex; align-items: center; gap: 8px; color: #52606d; font-size: 0.95rem; }
.busy[hidden] { display: none; }
.spin { width: 16px; height: 16px; border: 3px solid #cbd2d9; border-top-color: #1f7a5c; border-radius: 50%; animation: spin 0.9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
button:disabled { opacity: 0.6; cursor: default; }
.big { font-size: 1.2rem; font-weight: 700; }
.badge { display: inline-block; padding: 0 8px; border-radius: 99px; font-size: 0.85rem; font-weight: 700; background: #fde7c8; color: #b45309; }
a.btn, button { display: inline-block; padding: 8px 16px; border: 0; border-radius: 8px; background: #1f7a5c; color: #fff; font-size: 1rem; text-decoration: none; cursor: pointer; }
a.btn.sec, button.sec { background: #e4e7eb; color: #222; }
a.btn.danger, button.danger { background: #b42318; }
a.btn.wide { display: block; text-align: center; font-size: 1.2rem; padding: 14px; }
a.row { display: block; color: inherit; text-decoration: none; }
label { display: block; margin: 8px 0 2px; font-size: 0.9rem; color: #52606d; }
input[type=text], input[type=date], input[type=number], input[type=time], select, textarea { width: 100%; box-sizing: border-box; padding: 8px; font-size: 1rem; border: 1px solid #cbd2d9; border-radius: 6px; background: #fff; }
table { border-collapse: collapse; width: 100%; }
th, td { border-bottom: 1px solid #e4e7eb; padding: 6px 4px; text-align: left; font-size: 0.95rem; vertical-align: top; }
.photo { max-width: 100%; border: 1px solid #cbd2d9; border-radius: 6px; }
.tabs a { margin-right: 12px; }
.compare { display: block; }
.pv { position: sticky; top: 0; z-index: 5; background: #fff; border-radius: 8px; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25); margin: 10px 0; }
.pv-bar { display: flex; align-items: center; gap: 8px; padding: 4px 8px; }
.pv-bar .sub { flex: 1; margin: 0; }
.pv-bar button { padding: 2px 12px; font-size: 0.9rem; }
.pv-bar button[aria-pressed=true] { background: #1f7a5c; color: #fff; }
.pv-frame { position: relative; overflow: hidden; height: 42vh; background: #222; touch-action: none; border-radius: 0 0 8px 8px; }
.pv[data-size=small] .pv-frame { height: 20vh; }
.pv-img { position: absolute; left: 0; top: 0; width: 100%; height: 100%; object-fit: contain; user-select: none; -webkit-user-drag: none; }
.pick { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.pick input[type=file] { display: none; }
.thumbs { display: flex; flex-wrap: wrap; gap: 8px; list-style: none; padding: 0; }
.thumbs li { width: 96px; font-size: 0.75rem; word-break: break-all; }
.thumbs img { width: 96px; height: 96px; object-fit: cover; border-radius: 6px; border: 1px solid #cbd2d9; display: block; }
.thumbs .err { color: #b42318; }
nav { position: fixed; left: 0; right: 0; bottom: 0; display: flex; background: #fff; border-top: 1px solid #cbd2d9; }
nav a { flex: 1; padding: 12px 2px; text-align: center; font-size: 0.75rem; color: #444; text-decoration: none; }
nav a[aria-current] { color: #1f7a5c; font-weight: 700; background: #e3f4ee; }
@media (min-width: 800px) {
  nav { top: 0; right: auto; bottom: 0; width: 200px; flex-direction: column; border-top: 0; border-right: 1px solid #cbd2d9; padding-top: 16px; }
  nav a { flex: none; padding: 12px 20px; text-align: left; font-size: 1rem; }
  main { margin-left: 200px; max-width: none; padding: 24px 32px; }
  .compare { display: grid; grid-template-columns: minmax(280px, 1fr) minmax(320px, 1fr); gap: 16px; align-items: start; }
  .pv { top: 8px; }
  .pv-frame { height: calc(100vh - 100px); }
  .pv[data-size=small] .pv-frame { height: calc(50vh - 50px); }
}
`;

// 枠。currentPath はメニューで強調する画面（無ければ null）。script は /xxx.js の名前
export function layout({
  appTitle,
  heading,
  currentPath = null,
  body,
  script = null,
  refresh = 0,
}) {
  const nav = SCREENS.map(
    (s) =>
      `<a href="${s.path}"${s.path === currentPath ? ' aria-current="page"' : ''}>${esc(s.name)}</a>`,
  ).join('');
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refresh ? `<meta http-equiv="refresh" content="${Number(refresh)}">\n` : ''}<title>${esc(heading)} - ${esc(appTitle)}</title>
<style>${CSS}</style>
</head>
<body>
<nav aria-label="メニュー">${nav}</nav>
<main>
<h1>${esc(heading)}</h1>
${body}
</main>
${[script]
  .flat()
  .filter(Boolean)
  .map((s) => `<script src="/${esc(s)}" defer></script>`)
  .join('')}
</body>
</html>
`;
}

// 読み取り中の表示（動いている印と文字）。hidden を true にすると、はじめは隠す
export const busyLabel = (text, hidden = false) =>
  `<span class="busy" role="status"${hidden ? ' hidden' : ''}><span class="spin" aria-hidden="true"></span>${esc(text)}</span>`;

// data-busy のあるフォームを送るとき、ボタンを押せなくして「読み取り中…」を出す小さな script
export const BUSY_JS = `
for (const form of document.querySelectorAll('form[data-busy]')) {
  form.addEventListener('submit', () => {
    setTimeout(() => {
      for (const b of form.querySelectorAll('button')) b.disabled = true;
      const slot = form.querySelector('.busy');
      if (slot) slot.hidden = false;
    }, 0);
  });
}
window.addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  for (const form of document.querySelectorAll('form[data-busy]')) {
    for (const b of form.querySelectorAll('button')) b.disabled = false;
    const slot = form.querySelector('.busy');
    if (slot) slot.hidden = true;
  }
});
`;

// 2026-12-03 → 2026/12/03
export const slashDate = (d) => String(d).replaceAll('-', '/');

export const yen = (n) => `${Number(n).toLocaleString('en-US')}円`;

// 予約の見出し：2026/12/03 09:00
export const dateTime = (date, time) => `${slashDate(date)}${time ? ` ${time}` : ''}`;
