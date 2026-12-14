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

export function pmLink(project, from) {
  const q = from ? `?from=${encodeURIComponent(from)}` : '';
  return `/projects/${encodeURIComponent(project)}/pm${q}`;
}

// 全ページの枠。loggedIn のときだけ「ログアウト」を出す
// ask があれば、下の帯に「PM に相談」を出す（ask = { project, from }）
export function layout({ title, body, loggedIn = true, ask = null }) {
  const logout = loggedIn
    ? '<form method="post" action="/logout"><button class="out" type="submit">ログアウト</button></form>'
    : '';
  const askbar = ask
    ? `<div class="askbar"><div class="in"><small>いま見ている画面：<br>${esc(title)}</small><a class="btn pm" href="${esc(pmLink(ask.project, ask.from))}">PM に相談</a></div></div>`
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
${askbar}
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

export function homePage(ask) {
  return layout({
    ask,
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

export function projectsPage(projects, ask) {
  const rows = projects
    .map(
      (
        p,
      ) => `<div class="card"><div class="row"><h3><a href="/projects/${esc(p.id)}">${esc(p.title)}</a></h3></div>
<p class="small">資料 ${p.docCount} 件 ／ 最終更新 ${esc(formatDate(p.updated))}</p></div>`,
    )
    .join('\n');
  return layout({
    ask,
    title: 'プロジェクト一覧',
    body: `<div class="crumb"><a href="/">トップ</a> ＞ 作る</div>
<h1>プロジェクト一覧</h1>
<p><a class="btn" href="/projects/new">＋ 新しいプロジェクトを起こす</a></p>
${rows || '<p class="small">プロジェクトはまだありません。</p>'}`,
  });
}

const later = '<p class="small">次の版で使えるようになります。</p>';

export function projectPage(project, docs, ask) {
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
    ask,
    title: project.title,
    body: `<div class="crumb"><a href="/">トップ</a> ＞ <a href="/projects">作る</a> ＞ ${esc(project.title)}</div>
<h1>${esc(project.title)}</h1>
<div class="boxes">
<details class="box" open><summary>1. 概要</summary>${overview}</details>
<details class="box"><summary>2. 既存のものの使い方</summary>${later}</details>
<details class="box" open><summary>3. 設計書と資料</summary>${docList}</details>
<details class="box"><summary>4. やることリスト</summary>${later}</details>
<details class="box"><summary>5. プロジェクトだけのルール</summary>${later}</details>
<details class="box" open><summary>6. PM との相談</summary><p>このプロジェクトの会話です。資料の直しもここで頼めます。</p><p><a class="btn pm" href="${esc(pmLink(project.id, `/projects/${project.id}`))}">PM と話す</a></p></details>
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

function messageHtml(m) {
  const note = m.kind === 'note';
  const cls = m.role === 'you' ? 'me' : 'pm';
  const who = m.role === 'you' ? '' : '<small>PM</small>';
  return `<div class="msg ${cls}${note ? ' note' : ''}">${note ? '' : who}${esc(m.text)}</div>`;
}

// PM との相談の画面。JS が無くても、再読み込みで使える
export function pmPage({ project, chat, status, from, notice = '', draft = '' }) {
  const id = encodeURIComponent(project.id);
  const base = `/projects/${id}/pm`;
  const back = from
    ? `<a id="back" href="${esc(from)}">← 元の画面へ戻る</a>`
    : `<a id="back" href="/projects/${id}">← プロジェクトへ戻る</a>`;
  const msgs = chat.messages.map(messageHtml).join('\n');
  const slow = status.elapsedSec > 20;
  const waiting = status.running
    ? `<div class="think" id="think">${slow ? 'もう少しかかっています' : '考え中'}<span class="dots"></span> <span id="sec">${status.elapsedSec}</span> 秒</div>
<form method="post" action="${base}/cancel" id="cancelform"><input type="hidden" name="from" value="${esc(from)}"><button class="btn sub sm" type="submit">中止する</button></form>`
    : '';
  const err = notice ? `<div class="err">${esc(notice)}</div>` : '';
  const refresh = status.running
    ? `<noscript><meta http-equiv="refresh" content="5"></noscript>`
    : '';
  const page = layout({
    title: `PM との相談（${project.title}）`,
    body: `<div class="crumb">${back}</div>
<h1>PM との相談</h1>
<div class="ctx">いま見ている画面：${esc(from || '（指定なし）')}</div>
<p class="small">「${esc(project.title)}」の会話です。返事は数十秒かかることがあります。</p>
${err}
<div class="chat" id="chat">${msgs || '<p class="small" id="empty">まだ会話はありません。</p>'}</div>
<div id="wait">${waiting}</div>
<form class="chatform" method="post" action="${base}" id="sendform">
<input type="hidden" name="from" value="${esc(from)}">
<textarea id="t" name="text" placeholder="PM に伝えたいこと" required${status.running ? ' disabled' : ''}>${esc(draft)}</textarea>
<button class="btn" id="sb" type="submit"${status.running ? ' disabled' : ''}>送る</button>
</form>
<script>${PM_SCRIPT.replace('__BASE__', base)}</script>`,
  });
  return page.replace('</head>', `${refresh}</head>`);
}

// 2 秒ごとに状態を見て、変わったら会話を描き直す
const PM_SCRIPT = `
(function () {
  var base = '__BASE__';
  var chat = document.getElementById('chat');
  var wait = document.getElementById('wait');
  var t = document.getElementById('t');
  var sb = document.getElementById('sb');
  var from = document.querySelector('#sendform input[name=from]').value;
  var shown = chat.querySelectorAll('.msg').length;
  var wasRunning = !!document.getElementById('think');
  function render(s) {
    if (s.messages.length !== shown) {
      chat.textContent = '';
      s.messages.forEach(function (m) {
        var d = document.createElement('div');
        d.className = 'msg ' + (m.role === 'you' ? 'me' : 'pm') + (m.kind === 'note' ? ' note' : '');
        if (m.role !== 'you' && m.kind !== 'note') {
          var sm = document.createElement('small'); sm.textContent = 'PM'; d.appendChild(sm);
        }
        d.appendChild(document.createTextNode(m.text));
        chat.appendChild(d);
      });
      shown = s.messages.length;
      window.scrollTo(0, document.body.scrollHeight);
    }
    wait.textContent = '';
    if (s.running) {
      var d = document.createElement('div'); d.className = 'think';
      d.textContent = (s.elapsedSec > 20 ? 'もう少しかかっています' : '考え中') + '… ' + s.elapsedSec + ' 秒';
      var f = document.createElement('form'); f.method = 'post'; f.action = base + '/cancel';
      var h = document.createElement('input'); h.type = 'hidden'; h.name = 'from'; h.value = from;
      var b = document.createElement('button'); b.type = 'submit'; b.className = 'btn sub sm'; b.textContent = '中止する';
      f.appendChild(h); f.appendChild(b); wait.appendChild(d); wait.appendChild(f);
    }
    t.disabled = sb.disabled = s.running;
    if (wasRunning && !s.running) t.focus();
    wasRunning = s.running;
  }
  function poll() {
    fetch(base + '/status', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (s) { if (s) render(s); })
      .catch(function () {});
  }
  setInterval(poll, 2000);
})();
`;

// プロジェクトを起こす画面。入力を間違えたときは、入れた内容を残して理由を出す
export function newProjectPage({ values = {}, error = '' } = {}) {
  const err = error ? `<div class="err">${esc(error)}</div>` : '';
  return layout({
    title: 'プロジェクトを起こす',
    body: `<div class="crumb"><a href="/">トップ</a> ＞ <a href="/projects">作る</a> ＞ 起こす</div>
<h1>プロジェクトを起こす</h1>
${err}
<form method="post" action="/projects/new">
<label for="n">フォルダ名</label>
<input id="n" name="name" type="text" required maxlength="40" pattern="[a-z][a-z0-9\\-]{1,39}" autocapitalize="none" autocomplete="off" placeholder="例：step-dojo" value="${esc(values.name ?? '')}">
<p class="small">英小文字・数字・ハイフンだけ。先頭は英小文字で、2〜40 文字。あとから変えられません。</p>
<label for="t">表示名</label>
<input id="t" name="title" type="text" required maxlength="40" placeholder="例：歩数道場" value="${esc(values.title ?? '')}">
<label for="i">ざっくりした思いつき</label>
<textarea id="i" name="idea" maxlength="2000" placeholder="例：毎月の出費をスマホでさっと記録して、月末に見返したい">${esc(values.idea ?? '')}</textarea>
<p class="small">短くても大丈夫です（2000 文字まで）。この後、PM が質問します。</p>
<p><button class="btn big" type="submit">PM に相談して始める</button></p>
</form>`,
  });
}
