// 画面の HTML を組み立てる（試作と同じ作り・見た目）

export function esc(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

const pad = (n) => String(n).padStart(2, '0');

export function formatDate(d) {
  if (!d) return '―';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 全ページの枠。loggedIn のときだけ「ログアウト」を出す
export function layout({ title, body, loggedIn = true }) {
  const logout = loggedIn
    ? '<form method="post" action="/logout"><button class="out" type="submit">ログアウト</button></form>'
    : '';
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<header class="top"><div class="in"><a href="/">開発ポータル</a><span class="env">開発用</span><span class="sp"></span>${logout}</div></header>
<main>
${body}
</main>
</body></html>
`;
}

export function loginPage({ message = '', notSet = false } = {}) {
  const err = message ? `<div class="err">${esc(message)}</div>` : '';
  const form = notSet
    ? '<div class="note">パスワードがまだ決まっていません。ラズパイで npm run set-password を実行してください</div>'
    : `<div class="card">
<form method="post" action="/login">
<label for="u">ユーザー名</label>
<input id="u" name="username" type="text" autocomplete="username" autocapitalize="none" placeholder="ユーザー名を入れてください">
<label for="w">パスワード</label>
<input id="w" name="password" type="password" autocomplete="current-password" placeholder="パスワードを入れてください">
<p><button class="btn big" type="submit">入る</button></p>
</form>
</div>`;
  return layout({
    title: '開発ポータル ログイン',
    loggedIn: false,
    body: `<h1>開発ポータル</h1>
<p class="small">作る場所です。ふだん使う本番ポータルとは別の入口です。</p>
${err}
${form}`,
  });
}

export function homePage() {
  return layout({
    title: '開発ポータル',
    body: `<h1>開発ポータル</h1>
<p>どちらに進みますか。</p>
<div class="hero">
<a href="/projects"><b>作る</b>プロジェクトを進める<br><span class="small">一覧・設計書・資料</span></a>
<span class="off"><b>使う</b>準備中（第 2 段）</span>
</div>
<p class="small">本番ポータルは別の URL です（まだありません）。</p>`,
  });
}

export function projectsPage(projects) {
  const rows = projects
    .map(
      (
        p,
      ) => `<div class="card"><div class="row"><h3><a href="/projects/${esc(p.id)}">${esc(p.title)}</a></h3></div>
<p class="small">資料 ${p.docCount} 件 ／ 最終更新 ${esc(formatDate(p.updated))}</p></div>`,
    )
    .join('\n');
  return layout({
    title: 'プロジェクト一覧',
    body: `<div class="crumb"><a href="/">トップ</a> ＞ 作る</div>
<h1>プロジェクト一覧</h1>
<span class="btn off">＋ 新しいプロジェクトを起こす（次の版で）</span>
${rows || '<p class="small">プロジェクトはまだありません。</p>'}`,
  });
}

const later = '<p class="small">次の版で使えるようになります。</p>';

export function projectPage(project, docs) {
  const id = esc(project.id);
  const hasOverview = docs.some((d) => d.name === 'overview.html');
  const overview = hasOverview
    ? `<p><a href="/p/${id}/docs/overview.html">概要の資料を開く</a></p>`
    : '<p>まだありません</p>';
  const docList = docs.length
    ? `<ul>${docs
        .map(
          (d) =>
            `<li><a href="/p/${id}/docs/${encodeURIComponent(d.name)}">${esc(d.name)}</a> <span class="small">（更新 ${esc(formatDate(d.mtime))}）</span></li>`,
        )
        .join('')}</ul>`
    : '<p>まだありません</p>';
  return layout({
    title: project.title,
    body: `<div class="crumb"><a href="/">トップ</a> ＞ <a href="/projects">作る</a> ＞ ${esc(project.title)}</div>
<h1>${esc(project.title)}</h1>
<div class="boxes">
<details class="box" open><summary>1. 概要</summary>${overview}</details>
<details class="box"><summary>2. 既存のものの使い方</summary>${later}</details>
<details class="box" open><summary>3. 設計書と資料</summary>${docList}</details>
<details class="box"><summary>4. やることリスト</summary>${later}</details>
<details class="box"><summary>5. プロジェクトだけのルール</summary>${later}</details>
<details class="box"><summary>6. PM との相談</summary>${later}</details>
</div>`,
  });
}

// .md はそのまま表示する
export function markdownPage(name, text) {
  return layout({
    title: name,
    body: `<div class="crumb"><a href="javascript:history.back()">← 戻る</a></div>
<div class="docview"><h3>${esc(name)}</h3><pre style="white-space:pre-wrap;word-break:break-word">${esc(text)}</pre></div>`,
  });
}

export function notFoundPage() {
  return layout({
    title: '見つかりません',
    body: `<h1>見つかりません</h1>
<p>ページが見つかりませんでした。</p>
<p><a href="/">トップへ戻る</a></p>`,
  });
}
