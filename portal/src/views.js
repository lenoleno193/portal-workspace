// 画面の HTML を組み立てる（試作と同じ作り・見た目）
import { WISH_STATES, MAX_WISH_TEXT } from './wishes.js';
import { MAX_IMAGES, IMAGE_MAX_EDGE, UPLOAD_NAME_RE } from './uploads.js';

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

// embed は、PC の右の区画に入れる埋め込み用の形（帯や左の列がない）
export function pmLink(project, from, embed = false) {
  const q = [from ? `from=${encodeURIComponent(from)}` : '', embed ? 'embed=1' : '']
    .filter(Boolean)
    .join('&');
  return `/projects/${encodeURIComponent(project)}/pm${q ? `?${q}` : ''}`;
}

export function wishesLink(project) {
  return `/projects/${encodeURIComponent(project)}/wishes`;
}

// パンくず（上の帯）：[名前, リンク先] の並び。最後は今の画面でリンクにしない
// 狭い画面では、最後の 2 段だけを「‹ 親 ＞ 今の画面」と出す（css）
function crumbHtml(crumb) {
  const last = crumb.length - 1;
  return crumb
    .map(([name, href], i) =>
      i < last && href
        ? `<a class="c" href="${esc(href)}">${esc(name)}</a>`
        : `<span class="c">${esc(name)}</span>`,
    )
    .join('<span class="sep"> ＞ </span>');
}

// 本文の 1 行目（空行を除く）から、太字と行頭の箇条書きの印を外した要約の文字を作る
export function summaryText(text) {
  const first = String(text)
    .split('\n')
    .find((l) => l.trim());
  return (first ?? '')
    .replace(/^\s*[-*+・]\s+/, '')
    .replace(/\*\*/g, '')
    .trim();
}

// 「要約（最大 3 行）＋全文」。本文が 2 行以上のときだけ、全文を開いて見られる。key は描き直しで開いた枠を覚える目印
export function summaryHtml(text, key) {
  const lines = String(text)
    .split('\n')
    .filter((l) => l.trim());
  const full =
    lines.length > 1
      ? `<details class="full" data-id="${esc(key)}"><summary>全文を見る</summary><div class="fulltext">${esc(text)}</div></details>`
      : '';
  return `<div class="sum">${esc(summaryText(text))}</div>${full}`;
}

// 下の帯：同じ形のボタンを横に並べる（href が無いものは今いる画面で、押した形のまま・リンクにしない）、右端に「PM相談」
// ask = { project, from, name, links: [[名前, リンク先?, 読み上げ用の長い名前?]] }
function askbarHtml(ask) {
  const links = (ask.links ?? [])
    .map(([name, href, label = name]) =>
      href
        ? `<a class="btn sub" href="${esc(href)}" aria-label="${esc(label)}">${esc(name)}</a>`
        : `<span class="btn sub on" aria-current="page" aria-label="${esc(label)}">${esc(name)}</span>`,
    )
    .join('');
  return `<div class="askbar"><div class="in">${links}<a class="btn pm" href="${esc(pmLink(ask.project, ask.from))}" aria-label="PM に相談（${esc(ask.name)}）">PM相談</a></div></div>`;
}

// 使用率のメーター（ヘッダー用）。d は usage.js の usageDisplay の形
// 丸いリングは上から時計回りに伸びる。数字・文字でも分かるようにしてある
// 棒・文字は JS（public/usage.js）が data-w / data-f の印を目当てに書き換える
const RING_R = 15;
function gaugeHtml(w) {
  return `<span class="gauge lv-${w.level}${w.num.length > 2 ? ' wide' : ''}" data-w="${w.key}"><span class="ring"><svg viewBox="0 0 36 36" aria-hidden="true"><circle class="track" cx="18" cy="18" r="${RING_R}"/><circle class="fill" cx="18" cy="18" r="${RING_R}" pathLength="100" stroke-dasharray="${w.fill} 100"/></svg><b data-f="num">${esc(w.num)}</b></span><span class="gtxt"><i>${esc(w.name)}</i><em data-f="left">${esc(w.left)}</em></span></span>`;
}
function usageRowHtml(w) {
  return `<div class="urow lv-${w.level}" data-w="${w.key}"><div class="uname">${esc(w.name)}</div><div class="bar"><span data-f="bar" style="width:${w.fill}%"></span></div><div data-f="used">${esc(w.used)}</div><div class="small" data-f="reset">${esc(w.reset)}</div></div>`;
}
export function usageHtml(d) {
  return `<details class="usage" id="usage"><summary aria-label="${esc(d.aria)}">${d.windows.map(gaugeHtml).join('')}</summary>
<div class="usagebox">${d.windows.map(usageRowHtml).join('')}
<p class="small" data-f="note">${esc(d.note)}</p>
<p class="uerr" data-f="error"${d.error ? '' : ' hidden'}>${esc(d.error)}</p>
<button class="btn sm" type="button" data-f="refresh" hidden${d.refreshing ? ' disabled' : ''}>今すぐ更新</button></div>
</details>
<script src="/usage.js" defer></script>`;
}

// 左の列（幅 1000px 以上で出る）：「作る｜使う」・プロジェクトの一覧（最後に「＋ 新規作成」）。一覧の中身は、サーバーが send で差し替える
// here は今いる場所、project は { id } （今のプロジェクトを強調する）。新規作成の画面は印の id を @new にする
const SIDE_MARK = (id) => `<!--sideprojects:${esc(id)}-->`;
const MODE_SWITCH =
  '<div class="mode" role="group" aria-label="作る・使う"><span class="m on" aria-current="true">作る</span><span class="m off" role="link" aria-disabled="true" title="準備中です">使う<small>準備中</small></span></div>';
function sideHtml({ here = '', project = null }) {
  const id = project?.id ?? (here === 'new' ? '@new' : '');
  return `<nav class="side" aria-label="案内">${MODE_SWITCH}<div class="cap">プロジェクト</div>${SIDE_MARK(id)}</nav>`;
}

// 動いている作業（並び、または 1 つ）から、そのプロジェクトの札を取り出す
const liveOf = (live, id) => [live ?? []].flat().find((t) => t?.project === id) ?? null;

// 左の列の、プロジェクトの一覧。今のプロジェクトを強調し、動いている作業があれば小さな札を付ける
// 一覧の最後に「＋ 新規作成」を、仲間の形で入れる（currentId が @new のときは、それが今の場所）
export function sideProjectsHtml(projects, currentId, live = null) {
  const rows = projects
    .map((p) => {
      const on = p.id === currentId;
      return `<li><a class="pj${on ? ' on' : ''}" href="/projects/${encodeURIComponent(p.id)}" title="${esc(p.title)}"${on ? ' aria-current="true"' : ''}><span class="pn">${esc(p.title)}</span>${taskPill(liveOf(live, p.id))}</a></li>`;
    })
    .join('');
  const add =
    currentId === '@new'
      ? '<li><span class="pj add on" aria-current="page"><span class="pn">＋ 新規作成</span></span></li>'
      : '<li><a class="pj add" href="/projects/new"><span class="pn">＋ 新規作成</span></a></li>';
  return `<ul class="pl">${rows}${add}</ul>`;
}

// サーバーが send で、画面に入れておいた印を今の値に差し替える（左の列の一覧・プロジェクト名の横の札）
export function fillMarks(html, { projects = [], live = null } = {}) {
  return html.replace(/<!--(sideprojects|pill):([^>]*?)-->/g, (all, kind, id) =>
    kind === 'pill' ? taskPill(liveOf(live, id)) : sideProjectsHtml(projects, id, live),
  );
}

// 真ん中の上：プロジェクト名と状態の札、タブ「概要・資料・要望」。active は今のタブ（project / docs / wishes）
export function projectHead(project, active = '') {
  const base = `/projects/${encodeURIComponent(project.id)}`;
  const tab = (name, href, key) =>
    key === active
      ? `<a class="tab on" href="${href}" aria-current="page">${name}</a>`
      : `<a class="tab" href="${href}">${name}</a>`;
  return `<div class="phead"><div class="ptitle"><h1>${esc(project.title)}</h1><!--pill:${esc(project.id)}--></div><nav class="tabs" aria-label="プロジェクトの画面">${tab('概要', base, 'project')}${tab('資料', `${base}/docs`, 'docs')}${tab('要望', wishesLink(project.id), 'wishes')}</nav></div>`;
}

// 全ページの枠。loggedIn のときだけ「ログアウト」を出す
// crumb（[名前, リンク先] の並び）があれば、上の帯と一緒に固定の塊にして出す
// crumbEnd（リンクの HTML）は、その帯の右端に置く。並べ方の CSS が後ろから数えるので、先頭に書いて order で右へ送る
// ask があれば、下の帯を出す（上は「今どこか」、下は「どこへ行けるか・何ができるか」）。PC では、その project の PM を右の区画に置く
export const USAGE_MARK = '<!--usage-->';
// side = { here, project }：左の案内（幅 1000px 以上で出る）。here は今いる場所、project は { id }
// mainClass は本文の枠に付ける名前（画面ごとの PC の並べ方に使う）
// head は PC の真ん中の上に置く HTML（projectHead）
// embed は PC の右の区画に入れる形：帯・左の列・見出しがなく、リンクは上の窓で開く
export function layout({
  title,
  body,
  loggedIn = true,
  ask = null,
  crumb = [],
  crumbEnd = '',
  side = null,
  mainClass = '',
  head = '',
  headScript = '',
  embed = false,
}) {
  if (embed) {
    return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<base target="_top">
<link rel="stylesheet" href="/style.css">
</head>
<body class="embed">
<main${mainClass ? ` class="${mainClass}"` : ''}>
${body}
</main>
</body></html>
`;
  }
  const logout = loggedIn
    ? '<form method="post" action="/logout"><button class="out" type="submit">ログアウト</button></form>'
    : '';
  const meter = loggedIn ? USAGE_MARK : ''; // 中身はサーバーが send で差し替える
  const askbar = ask ? askbarHtml(ask) : '';
  const dock = ask
    ? `<aside class="pmdock" aria-label="PM との相談（${esc(ask.name ?? '')}）"><iframe title="PM との相談" data-src="${esc(pmLink(ask.project, ask.from, true))}"></iframe></aside>`
    : '';
  const sideNav = loggedIn ? sideHtml(side ?? {}) : '';
  const mainCls = [ask ? 'withbar' : '', mainClass].filter(Boolean).join(' ');
  const crumbBar = crumb.length
    ? `<nav class="crumb"><div class="in">${crumbEnd}${crumbHtml(crumb)}</div></nav>\n`
    : '';
  const frames = dock || body.includes('<iframe') ? `<script>${FRAME_SCRIPT}</script>\n` : '';
  // PM との区切り線（右の区画があるときだけ）。幅は前回の値を、描く前に当てる
  const split = dock
    ? '<div class="pmsplit" id="pmsplit" role="separator" aria-orientation="vertical" aria-label="PM の幅（左右の矢印で変えます）" tabindex="0" title="ドラッグで幅を変える（ダブルクリックで元に戻す）"></div>\n'
    : '';
  const splitHead = dock ? `<script>${SPLIT_HEAD}</script>\n` : '';
  const splitBody = dock ? `<script>${SPLIT_SCRIPT}</script>\n` : '';
  // 今のプロジェクトを覚える（PC でトップや一覧を開いたとき、前回のプロジェクトへ移すため）
  const scrollList =
    "var l=document.querySelector('.pl'),o=document.querySelector('.pl .on');if(l&&o)l.scrollTop=Math.max(0,o.getBoundingClientRect().top-l.getBoundingClientRect().top+l.scrollTop-(l.clientHeight-o.offsetHeight)/2);";
  const remember = loggedIn
    ? `<script>${
        side?.project?.id
          ? `try{localStorage.setItem('${LAST_KEY}',${JSON.stringify(side.project.id).replace(/</g, '\\u003c')})}catch(e){}`
          : ''
      }${scrollList}</script>\n`
    : '';
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="/style.css">
${splitHead}${headScript}</head>
<body class="${loggedIn ? `app${dock ? '' : ' nodock'}` : 'guest'}">
<a class="skip" href="#main">本文へ移る</a>
<div class="fixtop">
<header class="top"><div class="in"><a href="/">開発ポータル</a><span class="env">開発用</span><span class="sp"></span>${meter}${logout}</div></header>
${crumbBar}</div>
${sideNav}
<div class="center">
${head}<main id="main"${mainCls ? ` class="${mainCls}"` : ''}>
${body}
</main>
</div>
${askbar}
${dock}${split}
${frames}${splitBody}${remember}</body></html>
`;
}

const LAST_KEY = 'portal:lastProject';
const PM_WIDTH_KEY = 'portal:pmw';
// PM の枠の幅：描く前に、覚えていた幅を範囲に収めて当てる（PM 300px 以上・真ん中 420px 以上）
const SPLIT_HEAD = `(function(){try{if(!matchMedia('(min-width:1000px)').matches)return;var v=parseInt(localStorage.getItem('${PM_WIDTH_KEY}'),10);if(!(v>0))return;var r=document.documentElement;var sw=parseInt(getComputedStyle(r).getPropertyValue('--sw'),10)||240;v=Math.max(300,Math.min(v,innerWidth-sw-420));r.style.setProperty('--pw',v+'px');}catch(e){}})();`;
// 区切り線：つかんで動かす・ダブルクリックで元に戻す・左右の矢印で 16px ずつ。動かす間は枠がマウスを奪わない（CSS の body.dragging）
const SPLIT_SCRIPT = `(function(){
var sep=document.getElementById('pmsplit');var dock=document.querySelector('.pmdock');if(!sep||!dock)return;
var root=document.documentElement,body=document.body,KEY='${PM_WIDTH_KEY}',MIN=300,CENTER=420,STEP=16;
function sw(){return parseInt(getComputedStyle(root).getPropertyValue('--sw'),10)||240;}
function max(){return Math.max(MIN,innerWidth-sw()-CENTER);}
function cur(){return Math.round(dock.getBoundingClientRect().width);}
function aria(){sep.setAttribute('aria-valuemin',MIN);sep.setAttribute('aria-valuemax',max());sep.setAttribute('aria-valuenow',cur());}
function set(v,save){v=Math.max(MIN,Math.min(Math.round(v),max()));root.style.setProperty('--pw',v+'px');if(save){try{localStorage.setItem(KEY,String(v));}catch(e){}}aria();}
function end(){if(!body.classList.contains('dragging'))return;body.classList.remove('dragging');set(cur(),true);}
sep.addEventListener('pointerdown',function(e){if(e.button!==0)return;e.preventDefault();sep.setPointerCapture(e.pointerId);body.classList.add('dragging');});
sep.addEventListener('pointermove',function(e){if(body.classList.contains('dragging'))set(innerWidth-e.clientX,false);});
sep.addEventListener('pointerup',end);sep.addEventListener('pointercancel',end);sep.addEventListener('lostpointercapture',end);
sep.addEventListener('dblclick',function(){root.style.removeProperty('--pw');try{localStorage.removeItem(KEY);}catch(e){}aria();});
sep.addEventListener('keydown',function(e){if(e.key==='ArrowLeft'){e.preventDefault();set(cur()+STEP,true);}else if(e.key==='ArrowRight'){e.preventDefault();set(cur()-STEP,true);}});
addEventListener('resize',function(){var v=parseInt(root.style.getPropertyValue('--pw'),10);if(v>0)set(v,false);else aria();});
aria();
})();`;

// 枠（iframe）は、幅 1000px 以上のときだけ読み込む（スマホで余計な通信をしない）
const FRAME_SCRIPT = `(function(){var f=document.querySelectorAll('iframe[data-src]');var mq=window.matchMedia('(min-width:1000px)');function go(){if(!mq.matches)return;for(var i=0;i<f.length;i++)if(!f[i].getAttribute('src'))f[i].setAttribute('src',f[i].getAttribute('data-src'));}go();if(mq.addEventListener)mq.addEventListener('change',go);})();`;

// フレームの中にログイン画面が小さく出ないよう、上の窓ごとログインへ移す
const FRAME_BUST = `<script>if(window.top!==window.self)window.top.location.href=location.href;</script>`;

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
${form}
${FRAME_BUST}`,
  });
}

// PC では、トップと一覧のページは出さない：前回のプロジェクト、無ければ一覧の先頭、1 つも無ければ新規作成へ移す
// 行き先は、この画面にサーバーが書いた一覧の id との一致だけで決める（覚えていた値をそのまま URL に使わない）
// 幅 1000px 未満（スマホ）と、script が動かないときは、そのまま画面を出す
function redirectScript(projects) {
  const ids = JSON.stringify(projects.map((p) => p.id)).replace(/</g, '\\u003c');
  return `<script>(function(){try{if(!matchMedia('(min-width:1000px)').matches)return;var ids=${ids};var last=localStorage.getItem('${LAST_KEY}');var to=ids.indexOf(last)>=0?last:ids[0];document.documentElement.style.visibility='hidden';location.replace(to?'/projects/'+encodeURIComponent(to):'/projects/new');}catch(e){}})();</script>
`;
}

const portalAsk = (ask, links = []) => ask && { ...ask, name: 'ポータル', links };

// プロジェクトの札の並び（トップと一覧で同じ）。状態の札は、動いている作業があるときだけ色つき。PC では、無いときも「作業なし」を出す
function projectCardsHtml(projects, live) {
  const rows = projects
    .map((p) => {
      const state = taskPill(liveOf(live, p.id)) || '<span class="pill p-n pc">作業なし</span>';
      return `<div class="card"><div class="row"><h3><a href="/projects/${esc(p.id)}">${esc(p.title)}</a></h3>${state}</div>
<p class="small">資料 ${p.docCount} 件 ／ 最終更新 ${esc(formatDate(p.updated))}</p></div>`;
    })
    .join('\n');
  return `<div class="cards">${rows || '<p class="small">プロジェクトはまだありません。</p>'}</div>`;
}

export function homePage(ask, projects = [], live = null) {
  return layout({
    side: { here: 'home' },
    headScript: redirectScript(projects),
    mainClass: 'home',
    ask: portalAsk(ask),
    title: '開発ポータル',
    body: `<h1>開発ポータル</h1>
<p class="mob">どちらに進みますか。</p>
<div class="hero">
<a href="/projects"><b>作る</b>プロジェクトを進める<br><span class="small">一覧・設計書・資料</span></a>
<span class="off"><b>使う</b>準備中（第 2 段）</span>
</div>
<p class="small mob">本番ポータルは別の URL です（まだありません）。</p>
<div class="pchome">
<h2>作る：プロジェクト</h2>
${projectCardsHtml(projects, live)}
<p class="small later">使う（本番ポータル）は準備中です。まだ別の URL はありません。</p>
</div>`,
  });
}

export function projectsPage(projects, ask, live = null) {
  return layout({
    side: { here: 'projects' },
    headScript: redirectScript(projects),
    ask: portalAsk(ask, [['新規', '/projects/new', '＋ 新しいプロジェクト']]),
    title: 'プロジェクト一覧',
    crumb: [TOP, ['作る']],
    body: `<h1>プロジェクト一覧</h1>
${projectCardsHtml(projects, live)}`,
  });
}

const TOP = ['トップ', '/'];
const LIST = ['作る', '/projects'];
const projectCrumb = (project) => [
  TOP,
  LIST,
  [project.title, `/projects/${encodeURIComponent(project.id)}`],
];
// プロジェクトの画面の下の帯。here = 今いる画面（太字でリンクなし）
function projectAsk(project, ask, here) {
  if (!ask) return null;
  const docsHref =
    here === 'project' ? '#docs' : `/projects/${encodeURIComponent(project.id)}#docs`;
  const docs = ['資料', here === 'docs' ? null : docsHref, '資料'];
  const wishes = ['要望', here === 'wishes' ? null : wishesLink(project.id), '要望と作業の記録'];
  return { ...ask, name: project.title, links: [docs, wishes] };
}

const later = '<p class="small">次の版で使えるようになります。</p>';

// 資料の画面（PC の「資料」タブ）で開く資料：選ばれたもの、無ければ overview.html、それも無ければ先頭
export function pickDoc(docs, wanted) {
  return (
    docs.find((d) => d.name === wanted) ?? docs.find((d) => d.name === 'overview.html') ?? docs[0]
  );
}

const mdViewHtml = (name, text) =>
  `<div class="docview"><h3>${esc(name)}</h3><pre style="white-space:pre-wrap;word-break:break-word">${esc(text)}</pre></div>`;

// PC の「資料」タブ：左に一覧、右に選んだ資料の中身。HTML は枠（iframe）、Markdown はその場に出す
function docsPaneHtml(project, docs, opts) {
  if (!docs.length)
    return '<section class="pcdocs"><p class="small">資料はまだありません。</p></section>';
  const id = encodeURIComponent(project.id);
  const cur = pickDoc(docs, opts.doc);
  const list = docs
    .map((d) => {
      const href = `/projects/${id}/docs?doc=${encodeURIComponent(d.name)}`;
      const info = `<span class="dn">${esc(d.name)}</span><span class="small">更新 ${esc(formatDate(d.mtime))}</span>`;
      return d.name === cur.name
        ? `<li><a class="on" href="${href}" aria-current="page">${info}</a></li>`
        : `<li><a href="${href}">${info}</a></li>`;
    })
    .join('');
  const raw = `/p/${id}/docs/${encodeURIComponent(cur.name)}`;
  const isMd = cur.name.toLowerCase().endsWith('.md');
  const view = isMd
    ? mdViewHtml(cur.name, opts.mdText ?? '')
    : `<iframe class="docframe" title="${esc(cur.name)}" data-src="${raw}"></iframe>`;
  return `<section class="pcdocs"><nav class="doclist" aria-label="資料の一覧"><ul>${list}</ul></nav>
<div class="docpane"><div class="dochead"><b>${esc(cur.name)}</b><a class="btn sub sm" href="${raw}" target="_blank" rel="noopener">別の窓で開く</a></div>${view}</div></section>`;
}

// 「作る種類」の札。kind = { value: 'web' | 'android' | null（未定）, lock: '' | 'src' | 'task' }。
// ポータルには渡さない（空を返す）。ctx = { back: 'project'（概要）| 'pm'（相談）, from, embed }
// 相談の画面には、未定のときだけ出す
const KIND_NAME = { web: 'Web アプリ', android: 'スマホアプリ（作る機能は準備中）' };
const KIND_BUTTON = {
  web: 'Web アプリにする',
  android: 'スマホアプリにする（作る機能は準備中）',
};
export function kindCardHtml(project, kind, ctx = {}) {
  if (!kind) return '';
  const { back = 'project', from = '', embed = false } = ctx;
  if (back === 'pm' && kind.value) return '';
  const action = `/projects/${encodeURIComponent(project.id)}/kind${embed ? '?embed=1' : ''}`;
  const form = (value, cls) =>
    `<form method="post" action="${action}"${embed ? ' target="_self"' : ''}><input type="hidden" name="back" value="${back}"><input type="hidden" name="from" value="${esc(from)}"><input type="hidden" name="kind" value="${value}"><button class="${cls}" type="submit">${KIND_BUTTON[value]}</button></form>`;
  let inner;
  if (!kind.value) {
    inner = `<p>まだ決まっていません。PM に相談してから選べます</p><div class="row">${form('web', 'btn sub sm')}${form('android', 'btn sub sm')}</div>`;
  } else if (kind.lock) {
    const why =
      kind.lock === 'src'
        ? 'もう作り始めているので、変えるときは PM に相談してください。'
        : '作業が進んでいる間は、変えられません。';
    inner = `<p>${KIND_NAME[kind.value]}</p><p class="small">${why}</p>`;
  } else {
    const other = kind.value === 'web' ? 'android' : 'web';
    inner = `<p>${KIND_NAME[kind.value]}</p><details><summary class="small">変更する</summary><div class="row">${form(other, 'btn sub sm')}</div></details>`;
  }
  return `<div class="card kind"><h3>作る種類</h3>${inner}</div>`;
}

// PC の「概要」タブ：番号なしの 4 つの箱（資料は「資料」タブにある）。スマホの箱（.boxes）とは別に持つ
function pcBoxesHtml(project, hasOverview, appLink = '', kindCard = '') {
  const link = hasOverview
    ? `<p><a href="/projects/${encodeURIComponent(project.id)}/docs?doc=overview.html">概要の資料を開く</a></p>`
    : '<p>まだありません</p>';
  return `<div class="pcboxes"><details class="box" open><summary>概要</summary><div class="secbody">${link}${appLink}${kindCard}</div></details>
<details class="box" open><summary>既存のものの使い方</summary><div class="secbody">${later}</div></details>
<details class="box" open><summary>やることリスト</summary><div class="secbody">${later}</div></details>
<details class="box" open><summary>プロジェクトだけのルール</summary><div class="secbody">${later}</div></details></div>`;
}

// opts = { tab: 'project' | 'docs', doc, mdText }：PC のタブ。スマホは同じ画面で、箱を縦に並べる
export function projectPage(project, docs, ask, live = null, opts = {}) {
  const id = esc(project.id);
  const tab = opts.tab === 'docs' ? 'docs' : 'project';
  const hasOverview = docs.some((d) => d.name === 'overview.html');
  const kindCard = kindCardHtml(project, opts.kind, { back: 'project' });
  const appLink = opts.appUrl ? appLinkHtml(opts.appUrl) : '';
  const overview =
    (hasOverview
      ? `<p><a href="/p/${id}/docs/overview.html">概要の資料を開く</a></p>`
      : '<p>まだありません</p>') +
    appLink +
    kindCard;
  const docList = docs.length
    ? `<ul>${docs
        .map(
          (d) =>
            `<li><a href="/p/${id}/docs/${encodeURIComponent(d.name)}">${esc(d.name)}</a> <span class="small">（更新 ${esc(formatDate(d.mtime))}）</span></li>`,
        )
        .join('')}</ul>`
    : '<p>まだありません</p>';
  return layout({
    side: { here: 'project', project },
    head: projectHead(project, tab),
    mainClass: `tab-${tab}`,
    ask: projectAsk(project, ask, 'project'),
    title: project.title,
    crumb: [TOP, LIST, [project.title]],
    body: `<h1>${esc(project.title)}</h1>${opts.notice ? `<div class="err">${esc(opts.notice)}</div>` : ''}${liveOf(live, project.id) ? `<p class="mob">${taskPill(liveOf(live, project.id))}</p>` : ''}
<div class="boxes">
<details class="box" id="overview" open><summary>1. 概要</summary>${overview}</details>
<details class="box"><summary>2. 既存のものの使い方</summary>${later}</details>
<details class="box" id="docs" open><summary>3. 設計書と資料</summary>${docList}</details>
<details class="box"><summary>4. やることリスト</summary>${later}</details>
<details class="box"><summary>5. プロジェクトだけのルール</summary>${later}</details></div>
${tab === 'docs' ? docsPaneHtml(project, docs, opts) : pcBoxesHtml(project, hasOverview, appLink, kindCard)}`,
  });
}

// .md はそのまま表示する
export function markdownPage(project, name, text, ask) {
  return layout({
    side: { here: 'docs', project },
    head: projectHead(project, 'docs'),
    mainClass: 'mdp',
    ask: projectAsk(project, ask, 'docs'),
    title: name,
    crumb: [...projectCrumb(project), [name]],
    body: mdViewHtml(name, text),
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

// 作業の状態の色（色だけに頼らず、文字も出す）
const STATE_PILL = {
  preparing: 'p-b',
  fixing: 'p-b',
  checking: 'p-b',
  trial: 'p-y',
  queued: 'p-y',
  releasing: 'p-b',
  done: 'p-g',
  failed: 'p-r',
  cancelled: 'p-n',
};

export function formatElapsed(sec) {
  const m = Math.floor(sec / 60);
  return m > 0 ? `${m} 分 ${sec % 60} 秒` : `${sec} 秒`;
}

// 返事の中の資料の場所（docs/〜.html、.md）を、資料を見る画面へのリンクにする。esc のあとの文字に使う
const DOC_PATH =
  /(?<![\p{L}\p{N}_./-])(?:projects\/([\w-]+)\/|portal\/)?docs\/[\p{L}\p{N}_./-]+\.(?:html|md)(?![\p{L}\p{N}_])/gu;

// embed（PC の右の区画）のときは、真ん中の「資料」タブで開くリンクにする
export function linkDocs(escaped, projectId, embed = false) {
  return escaped.replace(DOC_PATH, (all, id) => {
    if (all.includes('..')) return all;
    const name = all.slice(all.indexOf('docs/') + 5);
    const pid = encodeURIComponent(id || projectId);
    const href = embed
      ? `/projects/${pid}/docs?doc=${encodeURIComponent(name)}`
      : `/p/${pid}/docs/${encodeURIComponent(name)}`;
    return `<a href="${href}">${all}</a>`;
  });
}

// PM の返事のマークダウンを、決まった形だけ HTML にする。元の文字は必ず先に esc でタグにならなくする
function inlineHtml(raw) {
  return esc(raw)
    .split(/(`[^`\n]+`)/)
    .map((part, i) =>
      i % 2
        ? `<code>${part.slice(1, -1)}</code>`
        : part.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>'),
    )
    .join('');
}

const tableCells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());
const isTableSep = (line) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(line);
const LIST_ITEM = /^(\s*)(?:([-*])|(\d+)\.)\s+(.*)$/;

function listHtml(items) {
  const tag = items[0].ordered ? 'ol' : 'ul';
  const lis = items.map(
    (it) => `<li>${inlineHtml(it.text)}${it.kids.length ? listHtml(it.kids) : ''}</li>`,
  );
  return `<${tag}>${lis.join('')}</${tag}>`;
}

export function markdownHtml(text, projectId, embed = false) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
    } else if (/^\s*```/.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
    } else if (/^\s*---+\s*$/.test(line)) {
      out.push('<hr>');
      i++;
    } else if (/^#{1,3}\s/.test(line)) {
      const level = line.match(/^#+/)[0].length + 2;
      out.push(`<h${level}>${inlineHtml(line.replace(/^#+\s+/, ''))}</h${level}>`);
      i++;
    } else if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const row = (cells, tag) =>
        `<tr>${cells.map((c) => `<${tag}>${inlineHtml(c)}</${tag}>`).join('')}</tr>`;
      const rows = [row(tableCells(line), 'th')];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) {
        rows.push(row(tableCells(lines[i]), 'td'));
      }
      out.push(`<div class="tablebox"><table>${rows.join('')}</table></div>`);
    } else if (LIST_ITEM.test(line)) {
      const items = [];
      for (; i < lines.length && LIST_ITEM.test(lines[i]); i++) {
        const [, indent, , num, body] = lines[i].match(LIST_ITEM);
        const item = { ordered: Boolean(num), text: body, kids: [] };
        if (indent.length >= 2 && items.length) items[items.length - 1].kids.push(item);
        else items.push(item);
      }
      out.push(listHtml(items));
    } else {
      const para = [];
      for (
        ;
        i < lines.length && lines[i].trim() && !/^\s*(```|---+\s*$|#{1,3}\s)/.test(lines[i]);
        i++
      ) {
        if (para.length && LIST_ITEM.test(lines[i])) break;
        para.push(inlineHtml(lines[i]));
      }
      out.push(`<p>${para.join('<br>')}</p>`);
    }
  }
  return linkDocs(out.join(''), projectId, embed);
}

function messageHtml(m, ctx, index) {
  // 前の作りの「要望」だけの札（kind が wish）は、記録は残して表示しない
  if (m.kind === 'wish') return '';
  if (m.kind === 'request') {
    // 済んだ札は出さない：要望に足した札、却下した札、反映済み・失敗・やめた作業の札
    if (m.wishId || m.rejectedAt) return '';
    if (m.taskId && ctx.doneTaskIds?.has(m.taskId)) return '';
  }
  const q = ctx.embed ? '?embed=1' : '';
  const form = (action, label, cls = 'btn sm', attrs = '') =>
    `<form method="post" action="${ctx.base}/${action}${q}"${ctx.embed ? ' target="_self"' : ''}${attrs}><input type="hidden" name="from" value="${esc(ctx.from)}"><input type="hidden" name="index" value="${index}"><button class="${cls}" type="submit">${label}</button></form>`;
  if (m.kind === 'request') {
    // 却下だけは、JS があれば押す前に確かめる
    const reject = form(
      'reject',
      '却下',
      'btn sub sm',
      ` onsubmit="return confirm('この札を却下しますか')"`,
    );
    const ask = form('request', '直す担当に頼む');
    const buttons = m.taskId
      ? `<span class="small">頼みました（作業 ${esc(m.taskId)}）</span>`
      : `<div class="row">${ask}${form('wish', '要望に足す')}${reject}</div>`;
    return `<div class="msg pm request"><small>直す担当への依頼</small>${esc(m.text)}${buttons}</div>`;
  }
  const note = m.kind === 'note';
  const cls = m.role === 'you' ? 'me' : 'pm';
  const who = m.role === 'you' ? '' : '<small>PM</small>';
  if (m.role !== 'you' && !note) {
    return `<div class="msg pm md">${who}${markdownHtml(m.text, ctx.project, ctx.embed)}</div>`;
  }
  const body =
    m.role === 'you'
      ? foldedHtml(m.text, ctx, index)
      : linkDocs(esc(m.text), ctx.project, ctx.embed);
  return `<div class="msg ${cls}${note ? ' note' : ''}">${note ? '' : who}${body}${thumbsHtml(m, ctx)}</div>`;
}

// 自分の長い発言は、最初の数行だけ出して、全文は「全文を表示」にたたむ（表示だけ。記録と PM に送る中身は全文のまま）
const FOLD_OVER_LINES = 8;
const FOLD_OVER_CHARS = 600;
const FOLD_SHOW_LINES = 6;
function foldedHtml(text, ctx, index) {
  const s = String(text);
  const lines = s.split('\n');
  const show = (t) => linkDocs(esc(t), ctx.project, ctx.embed);
  if (lines.length <= FOLD_OVER_LINES && s.length <= FOLD_OVER_CHARS) return show(s);
  const head = lines.slice(0, FOLD_SHOW_LINES).join('\n').slice(0, FOLD_OVER_CHARS);
  const rest = lines.length - head.split('\n').length;
  const label = rest > 0 ? `全文を表示（残り ${rest} 行）` : '全文を表示';
  return `${show(head)}<details data-id="${index}"><summary>${label}</summary>${show(s)}</details>`;
}

// 自分の発言につけた画像の小さな見本。押すと別の窓で大きく見られる
function thumbsHtml(m, ctx) {
  if (m.role !== 'you' || !Array.isArray(m.images) || !m.images.length) return '';
  const imgs = m.images
    .filter((n) => typeof n === 'string' && UPLOAD_NAME_RE.test(n))
    .map((n) => {
      const url = `/projects/${encodeURIComponent(ctx.project)}/uploads/${n}`;
      return `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="送った画像" loading="lazy"></a>`;
    });
  return imgs.length ? `<div class="thumbs">${imgs.join('')}</div>` : '';
}

// 会話の中身（画面の初めと、2 秒ごとの様子見の両方で同じものを使う）
export function chatHtml(messages, ctx) {
  return messages
    .map((m, i) => messageHtml(m, ctx, i))
    .filter(Boolean)
    .join('\n');
}

// 動いているアプリへのリンク（別の窓）
const appLinkHtml = (url) =>
  `<p><a class="btn sub sm" href="${esc(url)}" target="_blank" rel="noopener">アプリを開く（別の窓）</a> <span class="small">${esc(url)}</span></p>`;

// 「作業」の札。ctx = { from, embed }。経過時間は、画面の script が .tsec に入れる
export function taskCardHtml(t, ctx, withSec = false) {
  if (!t) return '';
  const act = `/projects/${encodeURIComponent(t.project)}/task/${encodeURIComponent(t.id)}`;
  const fq = ctx.embed ? '?embed=1' : '';
  const ft = ctx.embed ? ' target="_self"' : '';
  const hidden = `<input type="hidden" name="from" value="${esc(ctx.from)}">`;
  const log = t.log.length
    ? `<ul class="tlog">${t.log.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
    : '';
  const trial = t.trialUrl
    ? `<p><a class="btn sub sm" href="${esc(t.trialUrl)}" target="_blank" rel="noopener">試作を開く（別の窓）</a> <span class="small">${esc(t.trialUrl)}</span></p>`
    : '';
  const result = t.result ? `<div class="note">${esc(t.result)}</div>` : '';
  const app = t.appUrl ? appLinkHtml(t.appUrl) : '';
  const buttons = [];
  if (t.canReflect) {
    buttons.push(
      `<form method="post" action="${act}/reflect${fq}"${ft}>${hidden}<button class="btn" type="submit">本番に反映</button></form>`,
    );
  }
  if (t.canCancel) {
    buttons.push(
      `<form method="post" action="${act}/cancel${fq}"${ft}>${hidden}<button class="btn sub" type="submit">やめる</button></form>`,
    );
  }
  const tryBox = t.try ? tryHtml(t, act, fq, ft, hidden) : '';
  const sec = withSec ? formatElapsed(t.elapsedSec) : '';
  return `<div class="card task"><div class="row"><h3>作業</h3><span class="pill ${STATE_PILL[t.state] ?? 'p-n'}">${esc(t.label)}</span><span class="small">経過 <span class="tsec">${sec}</span></span></div>
<div class="small">指示：${summaryHtml(t.instruction, `i-${t.id}`)}</div>${trial}${tryBox}${log}${result}${app}<div class="row">${buttons.join('')}</div></div>`;
}

// 試作で確認待ちの札の「実行」の欄（アプリの try がある作業だけ）。画像は小さな見本からチェックで選ぶ
function tryHtml(t, act, fq, ft, hidden) {
  const { images, running, busy, result } = t.try;
  const pid = encodeURIComponent(t.project);
  const picks = images
    .map((n) => {
      const url = `/projects/${pid}/uploads/${n}`;
      return `<label class="tryimg"><input type="checkbox" name="image" value="${esc(n)}"><img src="${url}" alt="画像" loading="lazy"></label>`;
    })
    .join('');
  const run = `<form method="post" action="${act}/try${fq}"${ft}>${hidden}<div class="thumbs">${picks}</div><div class="row"><button class="btn sub sm" type="submit"${busy ? ' disabled' : ''}>実行</button>${running ? '<span class="small">実行中…</span>' : ''}</div></form>`;
  let last = '';
  if (result) {
    const send = `<form method="post" action="${act}/try-send${fq}"${ft}>${hidden}<button class="btn sub sm" type="submit">PM に送信</button></form>`;
    last = `<p class="small">結果：${esc(result.label)}（${esc(result.sec)} 秒、画像 ${esc(result.images)} 枚）</p><pre class="tryout">${esc(result.output)}</pre>${send}`;
  }
  return `<div class="try"><h4>実行</h4>${run}${last}</div>`;
}

// 作業の札は、進んでいる作業のときだけ出す（会話の下。ボタンを押すため）。
// 終わった作業は、要望の画面の「作業の記録」で見る
export function taskPlacement(t, ctx, withSec = false) {
  if (!t || !t.active) return { activeHtml: '', doneHtml: '' };
  return { activeHtml: taskCardHtml(t, ctx, withSec), doneHtml: '' };
}

// プロジェクトの一覧・画面に出す、小さな札
export function taskPill(t) {
  if (!t || !t.active) return '';
  const text =
    t.state === 'trial'
      ? '試作で確認待ち'
      : t.state === 'queued'
        ? '反映の順番待ち'
        : t.state === 'releasing'
          ? '反映中'
          : '作業中';
  return `<span class="pill ${STATE_PILL[t.state]}">${text}</span>`;
}

// PM の画面のパンくず。親は「来た元の画面」（from）。名前が分からない場所のときは、プロジェクトを親にする
function pmCrumb(project, from) {
  const here = ['PM との相談'];
  const path = (from || '').split('?')[0];
  const pid = encodeURIComponent(project.id);
  if (path === '/') return [TOP, here];
  if (path === '/projects') return [TOP, LIST, here];
  if (path === `/projects/${pid}`) return [TOP, LIST, [project.title, from], here];
  if (path === `/projects/${pid}/wishes`) {
    return [...projectCrumb(project), ['要望と作業の記録', from], here];
  }
  const doc = new RegExp(`^/p/${pid}/docs/([^/]+\\.md)$`).exec(path);
  if (doc) return [...projectCrumb(project), [decodeURIComponent(doc[1]), from], here];
  return [...projectCrumb(project), here];
}

// PM との相談の画面。JS が無くても、再読み込みで使える
// embed のときは、PC の右の区画に入れる形（帯・パンくず・左の列・見出しがない）。送信などの POST のあとも、この形のまま
export function pmPage({
  project,
  chat,
  status,
  from,
  notice = '',
  draft = '',
  task = null,
  embed = false,
  kind = null,
}) {
  const id = encodeURIComponent(project.id);
  const base = `/projects/${id}/pm`;
  const q = embed ? '?embed=1' : '';
  const msgs = chatHtml(chat.messages, {
    base,
    from,
    project: project.id,
    doneTaskIds: chat.doneTaskIds,
    embed,
  });
  const slow = status.elapsedSec > 20;
  const waiting = status.running
    ? `<div class="think" id="think">${slow ? 'もう少しかかっています' : '考え中'}<span class="dots"></span> <span id="sec">${status.elapsedSec}</span> 秒</div>
<form method="post" action="${base}/cancel${q}" target="_self" id="cancelform"><input type="hidden" name="from" value="${esc(from)}"><button class="btn sub sm" type="submit">中止する</button></form>`
    : '';
  const err = notice ? `<div class="err">${esc(notice)}</div>` : '';
  const { activeHtml, doneHtml } = taskPlacement(task, { from, embed }, true);
  const refresh =
    status.running || task?.active
      ? `<noscript><meta http-equiv="refresh" content="5"></noscript>`
      : '';
  const intro = embed
    ? `<div class="dockhead">PM との相談<span>${esc(project.title)}</span></div>`
    : `<h1>PM との相談</h1>
`;
  const lead = embed
    ? ''
    : `<div class="ctx">いま見ている画面：${esc(from || '（指定なし）')}</div>
<p class="small">「${esc(project.title)}」の会話です。返事は数十秒かかることがあります。</p>`;
  const page = layout({
    embed,
    side: { here: 'pm', project },
    head: projectHead(project),
    // 要望の画面には同じ作業の札があるので、右の区画では出さない
    mainClass: embed && from === wishesLink(project.id) ? 'pm notask' : 'pm',
    title: `PM との相談（${project.title}）`,
    crumb: pmCrumb(project, from),
    crumbEnd: `<a class="btn sub sm end" href="${esc(wishesLink(project.id))}" aria-label="要望と作業の記録">要望</a>`,
    body: `${intro}${lead}
${err}
<div class="chatscroll"><div class="chat" id="chat">${msgs || '<p class="small" id="empty">まだ会話はありません。</p>'}</div></div>
<div class="pmside"><div id="kindbox">${kindCardHtml(project, kind, { back: 'pm', from, embed })}</div><div id="donebox">${doneHtml}</div><div id="taskbox">${activeHtml}</div></div>
<div id="wait">${waiting}</div>
<div class="chatdock">
<form class="chatform" method="post" action="${base}${q}"${embed ? ' target="_self"' : ''} id="sendform">
<input type="hidden" name="from" value="${esc(from)}">
<textarea id="t" name="text" placeholder="PM に伝えたいこと" required${status.running ? ' disabled' : ''}>${esc(draft)}</textarea>
<input type="file" id="img" accept="image/*" multiple hidden>
<div class="btncol"><button class="btn sub" id="imgb" type="button" hidden>画像</button>
<button class="btn sub" id="voiceb" type="button" hidden>音声</button></div>
<button class="btn" id="sb" type="submit"${status.running ? ' disabled' : ''}>送る</button>
</form>
<div class="thumbs picks" id="picks"></div>
</div>
<script>${PM_SCRIPT.replace('__BASE__', base)
      .replace('__EMBED__', embed ? '1' : '')
      .replace('__MAX_IMAGES__', String(MAX_IMAGES))
      .replace('__MAX_EDGE__', String(IMAGE_MAX_EDGE))}</script>`,
  });
  return page.replace('</head>', `${refresh}</head>`);
}

// 2 秒ごとに状態を見て、変わったら会話と作業の札を描き直す
const PM_SCRIPT = `
(function () {
  var base = '__BASE__';
  var embed = '__EMBED__' === '1';
  var chat = document.getElementById('chat');
  var scroller = chat.parentNode;
  var wait = document.getElementById('wait');
  var taskbox = document.getElementById('taskbox');
  var donebox = document.getElementById('donebox');
  var kindbox = document.getElementById('kindbox');
  var t = document.getElementById('t');
  var sb = document.getElementById('sb');
  var from = document.querySelector('#sendform input[name=from]').value;
  var MAX_IMAGES = __MAX_IMAGES__;
  var MAX_EDGE = __MAX_EDGE__;
  var form = document.getElementById('sendform');
  var imgInput = document.getElementById('img');
  var imgBtn = document.getElementById('imgb');
  var picks = document.getElementById('picks');
  var picked = [];
  var sending = false;
  var lastChat = null;
  var lastTask = null;
  var lastDone = null;
  var lastKind = null;
  var wasRunning = !!document.getElementById('think');
  function fmt(sec) {
    var m = Math.floor(sec / 60);
    return m > 0 ? m + ' 分 ' + (sec % 60) + ' 秒' : sec + ' 秒';
  }
  // 開いたときと、新しい返事・お知らせが来たときは、一番下までスクロールする（会話の枠が動く画面と、ページ全体が動く画面の両方）
  function scrollToReply() {
    scroller.scrollTop = scroller.scrollHeight;
    window.scrollTo(0, document.body.scrollHeight);
  }
  scrollToReply();
  // 埋め込みは、真ん中の画面を切り替えて読み直されても、書きかけの文を残す
  if (embed) {
    var key = 'pmdraft:' + base;
    try {
      if (!t.value) t.value = sessionStorage.getItem(key) || '';
      t.addEventListener('input', function () { sessionStorage.setItem(key, t.value); });
      document.getElementById('sendform').addEventListener('submit', function () { sessionStorage.removeItem(key); });
    } catch (e) {}
  }
  // 音声：JS があるときだけ「音声」のボタンを出す。話した言葉は、入力欄のカーソルの位置に足す（今ある文字は消さない）
  var voiceBtn = document.getElementById('voiceb');
  var rec = null;
  var listening = false;
  var placeholder0 = t.placeholder;
  voiceBtn.hidden = false;
  function showVoiceError(text) {
    var old = document.getElementById('voiceerr');
    if (old) old.parentNode.removeChild(old);
    if (!text) return;
    var e = document.createElement('div'); e.className = 'err'; e.id = 'voiceerr'; e.textContent = text;
    form.parentNode.insertBefore(e, form);
  }
  function voiceUnavailable() {
    showVoiceError('この画面では音声のボタンが使えません。キーボードのマイクで話してください');
    t.focus();
  }
  function setListening(on) {
    listening = on;
    voiceBtn.textContent = on ? '止める' : '音声';
    voiceBtn.className = on ? 'btn rec' : 'btn sub';
    if (!on) t.placeholder = placeholder0;
  }
  function addAtCursor(text) {
    var s = t.selectionStart; var e = t.selectionEnd;
    if (typeof s !== 'number') { s = e = t.value.length; }
    t.value = t.value.slice(0, s) + text + t.value.slice(e);
    t.selectionStart = t.selectionEnd = s + text.length;
    t.dispatchEvent(new Event('input'));
  }
  voiceBtn.addEventListener('click', function () {
    if (listening && rec) { rec.stop(); return; }
    showVoiceError('');
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR || !window.isSecureContext) { voiceUnavailable(); return; }
    var failed = false;
    try {
      rec = new SR();
      rec.lang = 'ja-JP';
      rec.interimResults = true;
      rec.continuous = false;
      rec.onresult = function (ev) {
        var interim = '';
        for (var i = ev.resultIndex; i < ev.results.length; i++) {
          var r = ev.results[i];
          if (r.isFinal) { addAtCursor(r[0].transcript); } else { interim += r[0].transcript; }
        }
        t.placeholder = interim || placeholder0;
      };
      rec.onerror = function () { failed = true; voiceUnavailable(); };
      rec.onend = function () { setListening(false); if (!failed) t.focus(); };
      rec.start();
      setListening(true);
    } catch (err) {
      setListening(false);
      voiceUnavailable();
    }
  });
  // 画像：JS があるときだけ「画像」のボタンを出す。選んだ画像は送る前に小さな見本で並べ、1 枚ずつ外せる
  imgBtn.hidden = false;
  imgBtn.addEventListener('click', function () { imgInput.click(); });
  function showImgError(text) {
    var old = document.getElementById('imgerr');
    if (old) old.parentNode.removeChild(old);
    if (!text) return;
    var e = document.createElement('div'); e.className = 'err'; e.id = 'imgerr'; e.textContent = text;
    picks.parentNode.insertBefore(e, picks);
  }
  function drawPicks() {
    picks.textContent = '';
    picked.forEach(function (p, i) {
      var box = document.createElement('div'); box.className = 'pick';
      var im = document.createElement('img'); im.src = p.url; im.alt = '送る画像';
      var x = document.createElement('button'); x.type = 'button'; x.className = 'pickx'; x.textContent = '×';
      x.setAttribute('aria-label', '外す');
      x.addEventListener('click', function () {
        URL.revokeObjectURL(p.url); picked.splice(i, 1); showImgError(''); drawPicks();
      });
      box.appendChild(im); box.appendChild(x); picks.appendChild(box);
    });
    t.required = picked.length === 0;
  }
  // iPhone の HEIC・HEIF は、ブラウザが開けず送れないことがある。選んだ時点で、見本の上に知らせる
  function showImgWarn(on) {
    var old = document.getElementById('imgwarn');
    if (old) old.parentNode.removeChild(old);
    if (!on) return;
    var e = document.createElement('div'); e.className = 'note'; e.id = 'imgwarn'; e.textContent = 'この形式は送れないかもしれません';
    picks.parentNode.insertBefore(e, picks);
  }
  function isHeic(file) {
    var tail = file.name.toLowerCase().slice(-5);
    return file.type === 'image/heic' || file.type === 'image/heif' || tail === '.heic' || tail === '.heif';
  }
  imgInput.addEventListener('change', function () {
    showImgError('');
    showImgNote('');
    var files = imgInput.files;
    var heic = false;
    for (var k = 0; k < files.length; k++) {
      if (picked.length >= MAX_IMAGES) { showImgError('画像は ' + MAX_IMAGES + ' 枚までです'); break; }
      if (isHeic(files[k])) heic = true;
      picked.push({ file: files[k], url: URL.createObjectURL(files[k]) });
    }
    imgInput.value = '';
    drawPicks();
    showImgWarn(heic);
  });
  // 長い辺を MAX_EDGE 以下に縮めて JPEG にする（小さい PNG はそのまま。小さい画像は引き伸ばさない）
  function shrink(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var w = img.naturalWidth;
        var h = img.naturalHeight;
        var longSide = Math.max(w, h);
        if (file.type === 'image/png' && longSide <= MAX_EDGE && file.size <= 1048576) { resolve(file); return; }
        var scale = Math.min(1, MAX_EDGE / longSide);
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * scale));
        c.height = Math.max(1, Math.round(h * scale));
        var g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        c.toBlob(function (b) { if (b) resolve(b); else reject(new Error('縮められませんでした')); }, 'image/jpeg', 0.85);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('画像を読めませんでした')); };
      img.src = url;
    });
  }
  function setSending(on) {
    sending = on;
    t.disabled = sb.disabled = imgBtn.disabled = on || wasRunning;
  }
  // 縮める処理は 1 枚ずつ結果を受け取る（Promise.allSettled 相当。古いブラウザでも動くように、必ず成功で返す）
  var KEEP_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
  var KEEP_BYTES = 5 * 1024 * 1024;
  function formatName(file) {
    var sub = (file.type || '').split('/')[1];
    if (sub) return sub.toUpperCase();
    var dot = file.name.lastIndexOf('.');
    return dot >= 0 ? file.name.slice(dot + 1).toUpperCase() : '不明';
  }
  function shrinkOne(file) {
    return shrink(file).then(
      function (b) {
        return { ok: true, blob: b, ext: b.type === 'image/png' ? '.png' : '.jpg' };
      },
      function () {
        // 開けなかったときは、受け付ける形式で 5MB 以下なら、縮めずに元のファイルのまま送る
        if (KEEP_TYPES[file.type] && file.size <= KEEP_BYTES) return { ok: true, blob: file, ext: KEEP_TYPES[file.type] };
        return {
          ok: false,
          why: file.name + ' は開けない形式（' + formatName(file) + '）でした。スクリーンショットにするか、JPEG で保存し直して送ってください'
        };
      }
    );
  }
  function showImgNote(text) {
    var old = document.getElementById('imgnote');
    if (old) old.parentNode.removeChild(old);
    if (!text) return;
    var e = document.createElement('div'); e.className = 'note'; e.id = 'imgnote'; e.textContent = text;
    picks.parentNode.insertBefore(e, picks);
  }
  function sendWithImages() {
    showImgError('');
    showImgNote('');
    setSending(true);
    var sent = 0;
    var skipped = 0;
    var reasons = '';
    Promise.all(picked.map(function (p) { return shrinkOne(p.file); }))
      .then(function (results) {
        var oks = results.filter(function (x) { return x.ok; });
        skipped = results.length - oks.length;
        reasons = results.filter(function (x) { return !x.ok; }).map(function (x) { return x.why; }).join(' ／ ');
        if (!oks.length && !t.value.trim()) {
          // 送れる画像も文字も残らないので、送らずに理由だけ出す。送れなかった画像は外す
          picked = picked.filter(function (p, i) { if (results[i].ok) return true; URL.revokeObjectURL(p.url); return false; });
          drawPicks();
          showImgError(reasons);
          return null;
        }
        sent = oks.length;
        var fd = new FormData();
        fd.append('from', from);
        fd.append('text', t.value);
        oks.forEach(function (x, i) { fd.append('images', x.blob, 'image-' + (i + 1) + x.ext); });
        return fetch(base + (embed ? '?embed=1' : ''), { method: 'POST', body: fd, credentials: 'same-origin', cache: 'no-store' })
          .then(function (r) {
            return r.json().then(function (j) { return { r: r, j: j }; }, function () { return { r: r, j: null }; });
          });
      })
      .then(function (x) {
        if (!x) return;
        if (x.j && x.j.ok) {
          picked.forEach(function (p) { URL.revokeObjectURL(p.url); });
          picked = []; t.value = ''; drawPicks(); showImgWarn(false);
          try { sessionStorage.removeItem('pmdraft:' + base); } catch (e) {}
          wasRunning = true;
          if (sent) showImgNote('画像 ' + sent + ' 枚を送りました' + (skipped ? '（' + skipped + ' 枚は送れませんでした）' : ''));
          if (reasons) showImgError(reasons);
          poll();
        } else {
          showImgError((x.j && x.j.error) || '送れませんでした。もう一度試してください');
        }
      })
      .catch(function (err) {
        showImgError((err && err.message) || '送れませんでした。画像は 1 枚 5MB・4 枚までです');
      })
      .then(function () { setSending(false); });
  }
  form.addEventListener('submit', function (e) {
    if (!picked.length) return;
    e.preventDefault();
    if (!sending) sendWithImages();
  });
  // 描き直しても、開いていた枠（全文を見る など）は閉じ直さない
  function put(box, html) {
    var open = {};
    var opens = box.querySelectorAll('details[open]');
    for (var j = 0; j < opens.length; j++) open['k' + opens[j].getAttribute('data-id')] = true;
    box.innerHTML = html;
    var ds = box.querySelectorAll('details');
    for (var n = 0; n < ds.length; n++) if (open['k' + ds[n].getAttribute('data-id')]) ds[n].open = true;
  }
  function render(s) {
    var chatChanged = s.chatHtml !== lastChat;
    if (chatChanged) {
      put(chat, s.chatHtml || '<p class="small" id="empty">まだ会話はありません。</p>');
      if (lastChat !== null) scrollToReply();
      lastChat = s.chatHtml;
    }
    if (s.taskHtml !== lastTask) {
      put(taskbox, s.taskHtml);
      lastTask = s.taskHtml;
    }
    if (s.doneHtml !== lastDone) {
      put(donebox, s.doneHtml);
      lastDone = s.doneHtml;
    }
    // 作る種類の札：決まったら消える（入力欄は触らない）
    if (s.kindHtml !== undefined && s.kindHtml !== lastKind) {
      kindbox.innerHTML = s.kindHtml;
      lastKind = s.kindHtml;
    }
    var ts = document.querySelector('#taskbox .tsec, #donebox .tsec');
    if (ts && s.task) ts.textContent = fmt(s.task.elapsedSec);
    wait.textContent = '';
    if (s.running) {
      var d = document.createElement('div'); d.className = 'think';
      d.textContent = (s.elapsedSec > 20 ? 'もう少しかかっています' : '考え中') + '… ' + s.elapsedSec + ' 秒';
      var f = document.createElement('form'); f.method = 'post'; f.target = '_self'; f.action = base + '/cancel' + (embed ? '?embed=1' : '');
      var h = document.createElement('input'); h.type = 'hidden'; h.name = 'from'; h.value = from;
      var b = document.createElement('button'); b.type = 'submit'; b.className = 'btn sub sm'; b.textContent = '中止する';
      f.appendChild(h); f.appendChild(b); wait.appendChild(d); wait.appendChild(f);
    }
    t.disabled = sb.disabled = imgBtn.disabled = s.running || sending;
    if (wasRunning && !s.running) t.focus();
    wasRunning = s.running;
  }
  // 画面の上のお知らせ（ログイン切れ・つながらない）。同じものは何度も足さない
  var note = null;
  var noteKind = '';
  function showNote(kind, text, linkText) {
    if (noteKind === kind) return;
    hideNote();
    note = document.createElement('div'); note.className = 'err'; note.id = 'sessnote';
    note.appendChild(document.createTextNode(text + ' '));
    if (linkText) {
      var a = document.createElement('a'); a.href = location.href; a.target = '_self'; a.textContent = linkText;
      note.appendChild(a);
    }
    scroller.parentNode.insertBefore(note, scroller);
    noteKind = kind;
  }
  function hideNote() {
    if (note) note.parentNode.removeChild(note);
    note = null; noteKind = '';
  }
  var lastReply = Date.now();
  function poll() {
    fetch(base + '/status?from=' + encodeURIComponent(from) + (embed ? '&embed=1' : ''), { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('status ' + r.status); // 再起動中の 502 なども、つながらないと同じ扱い
        lastReply = Date.now();
        var type = r.headers.get('content-type') || '';
        if ((r.redirected && r.url.indexOf('/login') >= 0) || type.indexOf('json') < 0) {
          // 埋め込みの中にログイン画面が小さく出ないよう、上の窓ごとログインへ移す
          if (embed) { window.top.location.href = '/login'; return null; }
          showNote('login', 'ログインが切れました。ページを読み直して、ログインし直してください。', 'ページを読み直す');
          return null;
        }
        return r.json();
      })
      .then(function (s) { if (s) { hideNote(); render(s); } })
      .catch(function () {
        if (Date.now() - lastReply > 30000) {
          showNote('conn', 'ポータルにつながりません。少し待って読み直してください。', 'ページを読み直す');
        }
      });
  }
  setInterval(poll, 2000);
})();
`;

// 要望の画面の、描き直す 5 つの部分（画面の初めと、2 秒ごとの様子見の両方で同じものを使う）
// task = 進んでいる作業、records = 終わった作業（新しい順）
export function wishesParts({ project, wishes, task = null, records = [] }, withSec = false) {
  const base = wishesLink(project.id);
  const mark = (w) => (w.source === 'pm' ? 'PM' : '直接');
  const saved = wishes.filter((w) => w.state === 'saved');
  const going = wishes.filter((w) => w.state === 'making' || w.state === 'waiting');
  const done = wishes.filter((w) => w.state === 'done').reverse();
  const rows = saved
    .map(
      (w) =>
        `<li class="wish"><label><input type="checkbox" name="id" value="${esc(w.id)}"> ${esc(w.text)}</label> <span class="small">（${mark(w)}・${esc(formatDate(new Date(w.createdAt)))}）</span> <button class="btn sub sm" type="submit" name="del" value="${esc(w.id)}" formaction="${base}/delete">消す</button></li>`,
    )
    .join('');
  const make = `<p><button class="btn" type="submit" formaction="${base}/make">選んだ要望をまとめて作る</button></p>`;
  const savedHtml = saved.length
    ? `<form method="post" action="${base}/make">${make}<ul class="wishes">${rows}</ul></form>`
    : '<p class="small">ためた要望はありません。</p>';
  const goingHtml = going.length
    ? `<ul>${going.map((w) => `<li>${summaryHtml(w.text, `g-${w.id}`)} <span class="pill ${w.state === 'waiting' ? 'p-y' : 'p-b'}">${esc(WISH_STATES[w.state])}</span></li>`).join('')}</ul>`
    : '';
  const doneHtml = done.length
    ? `<ul>${done.map((w) => `<li>${summaryHtml(w.text, `d-${w.id}`)} <span class="small">（${esc(formatDate(w.doneAt ? new Date(w.doneAt) : null))}）</span></li>`).join('')}</ul>`
    : '<p class="small">まだありません。</p>';
  const ctx = { from: base };
  const taskHtml = task
    ? taskCardHtml(task, ctx, withSec)
    : '<p class="small">進んでいる作業はありません。</p>';
  const recordsHtml = records.length
    ? records
        .map(
          (t) =>
            `<details class="prevtask" data-id="${esc(t.id)}"><summary>${esc(formatDate(t.finishedAt ? new Date(t.finishedAt) : null))} ${esc(t.label)}：<span class="sum">${esc(summaryText(t.instruction))}</span></summary>${taskCardHtml(t, ctx)}</details>`,
        )
        .join('')
    : '<p class="small">まだありません。</p>';
  return { savedHtml, goingHtml, taskHtml, doneHtml, recordsHtml };
}

// 2 秒ごとに状態を見て、変わった部分だけを描き直す。
// 書きかけの文字は描き直さない場所にあり、付けたチェックと開いた記録は引き継ぐ
const WISHES_SCRIPT = `
(function () {
  var base = '__BASE__';
  var parts = { saved: 'wsaved', going: 'wgoing', task: 'wtask', done: 'wdone', records: 'wrecords' };
  var last = {};
  function fmt(sec) {
    var m = Math.floor(sec / 60);
    return m > 0 ? m + ' 分 ' + (sec % 60) + ' 秒' : sec + ' 秒';
  }
  function put(key, html) {
    if (html === last[key]) return;
    var box = document.getElementById(parts[key]);
    var checked = {};
    var inputs = box.querySelectorAll('input[name=id]');
    for (var i = 0; i < inputs.length; i++) if (inputs[i].checked) checked['k' + inputs[i].value] = true;
    var open = {};
    var opens = box.querySelectorAll('details[open]');
    for (var j = 0; j < opens.length; j++) open['k' + opens[j].getAttribute('data-id')] = true;
    box.innerHTML = html;
    var again = box.querySelectorAll('input[name=id]');
    for (var k = 0; k < again.length; k++) if (checked['k' + again[k].value]) again[k].checked = true;
    var ds = box.querySelectorAll('details');
    for (var n = 0; n < ds.length; n++) if (open['k' + ds[n].getAttribute('data-id')]) ds[n].open = true;
    last[key] = html;
  }
  function render(s) {
    put('saved', s.savedHtml);
    put('going', s.goingHtml);
    put('task', s.taskHtml);
    put('done', s.doneHtml);
    put('records', s.recordsHtml);
    var ts = document.querySelector('#wtask .tsec');
    if (ts && s.task) ts.textContent = fmt(s.task.elapsedSec);
  }
  function poll() {
    fetch(base + '/status', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) {
        var type = r.headers.get('content-type') || '';
        if (!r.ok || type.indexOf('json') < 0) return null;
        return r.json();
      })
      .then(function (s) { if (s) render(s); })
      .catch(function () {});
  }
  // 見出しごとの開け閉めを、プロジェクトごとにブラウザへ覚える（外側の枠は描き直さない）
  var secs = document.querySelectorAll('details.sec');
  var memo = {};
  try { memo = JSON.parse(localStorage.getItem('wishsec:' + base) || '{}') || {}; } catch (e) { memo = {}; }
  for (var q = 0; q < secs.length; q++) {
    (function (d) {
      var name = d.getAttribute('data-sec');
      if (memo[name] === false) d.open = false;
      d.addEventListener('toggle', function () {
        memo[name] = d.open;
        try { localStorage.setItem('wishsec:' + base, JSON.stringify(memo)); } catch (e) {}
      });
    })(secs[q]);
  }
  setInterval(poll, 2000);
})();
`;

// 要望の画面。JS が無くても、送信と再読み込みで使える
export function wishesPage({
  project,
  wishes,
  task = null,
  records = [],
  notice = '',
  draft = '',
}) {
  const base = wishesLink(project.id);
  const p = wishesParts({ project, wishes, task, records }, true);
  const err = notice ? `<div class="err">${esc(notice)}</div>` : '';
  const page = layout({
    side: { here: 'wishes', project },
    head: projectHead(project, 'wishes'),
    mainClass: 'wishes',
    ask: projectAsk(project, { project: project.id, from: base }, 'wishes'),
    title: `要望と作業の記録（${project.title}）`,
    crumb: [...projectCrumb(project), ['要望と作業の記録']],
    body: `<h1>要望と作業の記録</h1>
<p class="small">「${esc(project.title)}」の要望です。ためて、選んで、まとめて作れます。</p>
${err}
<div class="cols"><div>
<details class="sec" open data-sec="add"><summary>要望を足す</summary>
<form method="post" action="${base}/add">
<textarea name="text" maxlength="${MAX_WISH_TEXT}" placeholder="作ってほしいこと（${MAX_WISH_TEXT} 文字まで）" required>${esc(draft)}</textarea>
<p><button class="btn" type="submit">ためる</button></p>
</form></details>
<details class="sec" open data-sec="saved"><summary>ためた要望</summary>
<div id="wsaved" class="secbody">${p.savedHtml}</div></details>
</div><div>
<details class="sec" open data-sec="going"><summary>進んでいる作業</summary>
<div class="secbody"><div id="wgoing">${p.goingHtml}</div><div id="wtask">${p.taskHtml}</div></div></details>
<details class="sec" open data-sec="done"><summary>済んだ要望</summary>
<div id="wdone" class="secbody">${p.doneHtml}</div></details>
<details class="sec" open data-sec="records"><summary>作業の記録</summary>
<div id="wrecords" class="secbody">${p.recordsHtml}</div></details>
</div></div>
<script>${WISHES_SCRIPT.replace('__BASE__', base)}</script>`,
  });
  return task
    ? page.replace('</head>', '<noscript><meta http-equiv="refresh" content="5"></noscript></head>')
    : page;
}

// プロジェクトを起こす画面。入力を間違えたときは、入れた内容を残して理由を出す
export function newProjectPage({ values = {}, error = '' } = {}) {
  const err = error ? `<div class="err">${esc(error)}</div>` : '';
  return layout({
    side: { here: 'new' },
    mainClass: 'newp',
    title: 'プロジェクトを起こす',
    crumb: [TOP, LIST, ['起こす']],
    body: `<h1>プロジェクトを起こす</h1>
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
