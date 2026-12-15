// 画面の HTML を組み立てる（試作と同じ作り・見た目）
import { WISH_STATES, MAX_WISH_TEXT } from './wishes.js';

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

// 左の案内：トップ・一覧・新規。プロジェクトの中では、その下にプロジェクト名と「概要・資料・要望・PM相談」
// 下の帯（askbarHtml）と同じ行き先・from にする。今いる場所は aria-current と太字・色で示す
function sideHtml({ here = '', project = null, from = '' }) {
  const item = (name, href, key) =>
    key === here
      ? `<span class="on" aria-current="page">${esc(name)}</span>`
      : `<a href="${esc(href)}">${esc(name)}</a>`;
  const main = [
    item('トップ', '/', 'home'),
    item('プロジェクト一覧', '/projects', 'projects'),
    item('＋ 新規プロジェクト', '/projects/new', 'new'),
  ].join('');
  let sub = '';
  if (project) {
    const base = `/projects/${encodeURIComponent(project.id)}`;
    sub = `<div class="sidename">${esc(project.title)}</div>${[
      item('概要', `${base}#overview`, 'project'),
      item('資料', `${base}#docs`, 'docs'),
      item('要望', wishesLink(project.id), 'wishes'),
      item('PM相談', pmLink(project.id, from), 'pm'),
    ].join('')}`;
  }
  return `<nav class="side" aria-label="案内">${main}${sub}</nav>`;
}

// 全ページの枠。loggedIn のときだけ「ログアウト」を出す
// crumb（[名前, リンク先] の並び）があれば、上の帯と一緒に固定の塊にして出す
// crumbEnd（リンクの HTML）は、その帯の右端に置く。並べ方の CSS が後ろから数えるので、先頭に書いて order で右へ送る
// ask があれば、下の帯を出す（上は「今どこか」、下は「どこへ行けるか・何ができるか」）
export const USAGE_MARK = '<!--usage-->';
// side = { here, project, from }：左の案内（幅 1000px 以上で出る）。here は今いる場所、project は { id, title }
// mainClass は本文の枠に付ける名前（画面ごとの PC の並べ方に使う）
export function layout({
  title,
  body,
  loggedIn = true,
  ask = null,
  crumb = [],
  crumbEnd = '',
  side = null,
  mainClass = '',
}) {
  const logout = loggedIn
    ? '<form method="post" action="/logout"><button class="out" type="submit">ログアウト</button></form>'
    : '';
  const meter = loggedIn ? USAGE_MARK : ''; // 中身はサーバーが send で差し替える
  const askbar = ask ? askbarHtml(ask) : '';
  const sideNav = loggedIn ? sideHtml(side ?? {}) : '';
  const mainCls = [ask ? 'withbar' : '', mainClass].filter(Boolean).join(' ');
  const crumbBar = crumb.length
    ? `<nav class="crumb"><div class="in">${crumbEnd}${crumbHtml(crumb)}</div></nav>\n`
    : '';
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="/style.css">
</head>
<body class="${loggedIn ? 'app' : 'guest'}">
<div class="fixtop">
<header class="top"><div class="in"><a href="/">開発ポータル</a><span class="env">開発用</span><span class="sp"></span>${meter}${logout}</div></header>
${crumbBar}</div>
${sideNav}
<main${mainCls ? ` class="${mainCls}"` : ''}>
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

const portalAsk = (ask, links = []) => ask && { ...ask, name: 'ポータル', links };

export function homePage(ask) {
  return layout({
    side: { here: 'home' },
    mainClass: 'home',
    ask: portalAsk(ask),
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

export function projectsPage(projects, ask, live = null) {
  const rows = projects
    .map(
      (
        p,
      ) => `<div class="card"><div class="row"><h3><a href="/projects/${esc(p.id)}">${esc(p.title)}</a></h3>${live?.project === p.id ? taskPill(live) : ''}</div>
<p class="small">資料 ${p.docCount} 件 ／ 最終更新 ${esc(formatDate(p.updated))}</p></div>`,
    )
    .join('\n');
  return layout({
    side: { here: 'projects' },
    ask: portalAsk(ask, [['新規', '/projects/new', '＋ 新しいプロジェクト']]),
    title: 'プロジェクト一覧',
    crumb: [TOP, ['作る']],
    body: `<h1>プロジェクト一覧</h1>
<div class="cards">${rows || '<p class="small">プロジェクトはまだありません。</p>'}</div>`,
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

export function projectPage(project, docs, ask, live = null) {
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
    side: { here: 'project', project, from: ask?.from },
    ask: projectAsk(project, ask, 'project'),
    title: project.title,
    crumb: [TOP, LIST, [project.title]],
    body: `<h1>${esc(project.title)}</h1>${live?.project === project.id ? `<p>${taskPill(live)}</p>` : ''}
<div class="boxes">
<details class="box" id="overview" open><summary>1. 概要</summary>${overview}</details>
<details class="box"><summary>2. 既存のものの使い方</summary>${later}</details>
<details class="box" id="docs" open><summary>3. 設計書と資料</summary>${docList}</details>
<details class="box"><summary>4. やることリスト</summary>${later}</details>
<details class="box"><summary>5. プロジェクトだけのルール</summary>${later}</details></div>`,
  });
}

// .md はそのまま表示する
export function markdownPage(project, name, text, ask) {
  return layout({
    side: { here: 'docs', project, from: ask?.from },
    ask: projectAsk(project, ask, 'docs'),
    title: name,
    crumb: [...projectCrumb(project), [name]],
    body: `<div class="docview"><h3>${esc(name)}</h3><pre style="white-space:pre-wrap;word-break:break-word">${esc(text)}</pre></div>`,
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

export function linkDocs(escaped, projectId) {
  return escaped.replace(DOC_PATH, (all, id) => {
    if (all.includes('..')) return all;
    const name = all.slice(all.indexOf('docs/') + 5);
    return `<a href="/p/${encodeURIComponent(id || projectId)}/docs/${encodeURIComponent(name)}">${all}</a>`;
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

export function markdownHtml(text, projectId) {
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
  return linkDocs(out.join(''), projectId);
}

function messageHtml(m, ctx, index) {
  // 前の作りの「要望」だけの札（kind が wish）は、記録は残して表示しない
  if (m.kind === 'wish') return '';
  if (m.kind === 'request') {
    // 済んだ札は出さない：要望に足した札、却下した札、反映済み・失敗・やめた作業の札
    if (m.wishId || m.rejectedAt) return '';
    if (m.taskId && ctx.doneTaskIds?.has(m.taskId)) return '';
  }
  const form = (action, label, cls = 'btn sm', attrs = '') =>
    `<form method="post" action="${ctx.base}/${action}"${attrs}><input type="hidden" name="from" value="${esc(ctx.from)}"><input type="hidden" name="index" value="${index}"><button class="${cls}" type="submit">${label}</button></form>`;
  if (m.kind === 'request') {
    // 却下だけは、JS があれば押す前に確かめる
    const reject = form(
      'reject',
      '却下',
      'btn sub sm',
      ` onsubmit="return confirm('この札を却下しますか')"`,
    );
    const ask = ctx.canFix === false ? '' : form('request', '直す担当に頼む');
    const buttons = m.taskId
      ? `<span class="small">頼みました（作業 ${esc(m.taskId)}）</span>`
      : `<div class="row">${ask}${form('wish', '要望に足す')}${reject}</div>`;
    return `<div class="msg pm request"><small>直す担当への依頼</small>${esc(m.text)}${buttons}</div>`;
  }
  const note = m.kind === 'note';
  const cls = m.role === 'you' ? 'me' : 'pm';
  const who = m.role === 'you' ? '' : '<small>PM</small>';
  if (m.role !== 'you' && !note) {
    return `<div class="msg pm md">${who}${markdownHtml(m.text, ctx.project)}</div>`;
  }
  return `<div class="msg ${cls}${note ? ' note' : ''}">${note ? '' : who}${linkDocs(esc(m.text), ctx.project)}</div>`;
}

// 会話の中身（画面の初めと、2 秒ごとの様子見の両方で同じものを使う）
export function chatHtml(messages, ctx) {
  return messages
    .map((m, i) => messageHtml(m, ctx, i))
    .filter(Boolean)
    .join('\n');
}

// 「作業」の札。ctx = { from }。経過時間は、画面の script が .tsec に入れる
export function taskCardHtml(t, ctx, withSec = false) {
  if (!t) return '';
  const act = `/projects/${encodeURIComponent(t.project)}/task/${encodeURIComponent(t.id)}`;
  const hidden = `<input type="hidden" name="from" value="${esc(ctx.from)}">`;
  const log = t.log.length
    ? `<ul class="tlog">${t.log.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
    : '';
  const trial = t.trialUrl
    ? `<p><a class="btn sub sm" href="${esc(t.trialUrl)}" target="_blank" rel="noopener">試作を開く（別の窓）</a> <span class="small">${esc(t.trialUrl)}</span></p>`
    : '';
  const result = t.result ? `<div class="note">${esc(t.result)}</div>` : '';
  const buttons = [];
  if (t.canReflect) {
    buttons.push(
      `<form method="post" action="${act}/reflect">${hidden}<button class="btn" type="submit">本番に反映</button></form>`,
    );
  }
  if (t.canCancel) {
    buttons.push(
      `<form method="post" action="${act}/cancel">${hidden}<button class="btn sub" type="submit">やめる</button></form>`,
    );
  }
  const sec = withSec ? formatElapsed(t.elapsedSec) : '';
  return `<div class="card task"><div class="row"><h3>作業</h3><span class="pill ${STATE_PILL[t.state] ?? 'p-n'}">${esc(t.label)}</span><span class="small">経過 <span class="tsec">${sec}</span></span></div>
<div class="small">指示：${summaryHtml(t.instruction, `i-${t.id}`)}</div>${trial}${log}${result}<div class="row">${buttons.join('')}</div></div>`;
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
    t.state === 'trial' ? '試作で確認待ち' : t.state === 'releasing' ? '反映中' : '作業中';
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
export function pmPage({ project, chat, status, from, notice = '', draft = '', task = null }) {
  const id = encodeURIComponent(project.id);
  const base = `/projects/${id}/pm`;
  const msgs = chatHtml(chat.messages, {
    base,
    from,
    project: project.id,
    doneTaskIds: chat.doneTaskIds,
  });
  const slow = status.elapsedSec > 20;
  const waiting = status.running
    ? `<div class="think" id="think">${slow ? 'もう少しかかっています' : '考え中'}<span class="dots"></span> <span id="sec">${status.elapsedSec}</span> 秒</div>
<form method="post" action="${base}/cancel" id="cancelform"><input type="hidden" name="from" value="${esc(from)}"><button class="btn sub sm" type="submit">中止する</button></form>`
    : '';
  const err = notice ? `<div class="err">${esc(notice)}</div>` : '';
  const { activeHtml, doneHtml } = taskPlacement(task, { from }, true);
  const refresh =
    status.running || task?.active
      ? `<noscript><meta http-equiv="refresh" content="5"></noscript>`
      : '';
  const page = layout({
    side: { here: 'pm', project, from },
    mainClass: 'pm',
    title: `PM との相談（${project.title}）`,
    crumb: pmCrumb(project, from),
    crumbEnd: `<a class="btn sub sm end" href="${esc(wishesLink(project.id))}" aria-label="要望と作業の記録">要望</a>`,
    body: `<h1>PM との相談</h1>
<div class="ctx">いま見ている画面：${esc(from || '（指定なし）')}</div>
<p class="small">「${esc(project.title)}」の会話です。返事は数十秒かかることがあります。</p>
${err}
<div class="chat" id="chat">${msgs || '<p class="small" id="empty">まだ会話はありません。</p>'}</div>
<div class="pmside"><div id="donebox">${doneHtml}</div><div id="taskbox">${activeHtml}</div>
<div class="pmhint"><b>作業の札</b><p class="small">PM が直しを頼める形にすると、進んでいる作業がここに出ます。ためておきたい要望は、「要望と作業の記録」へ。</p><a class="btn sub sm" href="${esc(wishesLink(project.id))}">要望と作業の記録</a></div></div>
<div id="wait">${waiting}</div>
<div class="chatdock">
<form class="chatform" method="post" action="${base}" id="sendform">
<input type="hidden" name="from" value="${esc(from)}">
<textarea id="t" name="text" placeholder="PM に伝えたいこと" required${status.running ? ' disabled' : ''}>${esc(draft)}</textarea>
<button class="btn" id="sb" type="submit"${status.running ? ' disabled' : ''}>送る</button>
</form>
</div>
<script>${PM_SCRIPT.replace('__BASE__', base)}</script>`,
  });
  return page.replace('</head>', `${refresh}</head>`);
}

// 2 秒ごとに状態を見て、変わったら会話と作業の札を描き直す
const PM_SCRIPT = `
(function () {
  var base = '__BASE__';
  var chat = document.getElementById('chat');
  var wait = document.getElementById('wait');
  var taskbox = document.getElementById('taskbox');
  var donebox = document.getElementById('donebox');
  var t = document.getElementById('t');
  var sb = document.getElementById('sb');
  var from = document.querySelector('#sendform input[name=from]').value;
  var lastChat = null;
  var lastTask = null;
  var lastDone = null;
  var wasRunning = !!document.getElementById('think');
  function fmt(sec) {
    var m = Math.floor(sec / 60);
    return m > 0 ? m + ' 分 ' + (sec % 60) + ' 秒' : sec + ' 秒';
  }
  // 開いたときと、新しい返事・お知らせが来たときは、一番下までスクロールする
  function scrollToReply() {
    window.scrollTo(0, document.body.scrollHeight);
  }
  scrollToReply();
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
      chat.innerHTML = s.chatHtml || '<p class="small" id="empty">まだ会話はありません。</p>';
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
    var ts = document.querySelector('#taskbox .tsec, #donebox .tsec');
    if (ts && s.task) ts.textContent = fmt(s.task.elapsedSec);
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
  // 画面の上のお知らせ（ログイン切れ・つながらない）。同じものは何度も足さない
  var note = null;
  var noteKind = '';
  function showNote(kind, text, linkText) {
    if (noteKind === kind) return;
    hideNote();
    note = document.createElement('div'); note.className = 'err'; note.id = 'sessnote';
    note.appendChild(document.createTextNode(text + ' '));
    if (linkText) {
      var a = document.createElement('a'); a.href = location.href; a.textContent = linkText;
      note.appendChild(a);
    }
    chat.parentNode.insertBefore(note, chat);
    noteKind = kind;
  }
  function hideNote() {
    if (note) note.parentNode.removeChild(note);
    note = null; noteKind = '';
  }
  var lastReply = Date.now();
  function poll() {
    fetch(base + '/status?from=' + encodeURIComponent(from), { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('status ' + r.status); // 再起動中の 502 なども、つながらないと同じ扱い
        lastReply = Date.now();
        var type = r.headers.get('content-type') || '';
        if ((r.redirected && r.url.indexOf('/login') >= 0) || type.indexOf('json') < 0) {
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

export const FIXER_OFF = 'このプロジェクトの直す担当は、設定を書いたら使えます';

// 要望の画面の、描き直す 5 つの部分（画面の初めと、2 秒ごとの様子見の両方で同じものを使う）
// task = 進んでいる作業、records = 終わった作業（新しい順）
export function wishesParts(
  { project, wishes, task = null, records = [], canFix },
  withSec = false,
) {
  const base = wishesLink(project.id);
  const mark = (w) => (w.source === 'pm' ? 'PM' : '直接');
  const saved = wishes.filter((w) => w.state === 'saved');
  const going = wishes.filter((w) => w.state === 'making' || w.state === 'waiting');
  const done = wishes.filter((w) => w.state === 'done').reverse();
  const rows = saved
    .map(
      (w) =>
        `<li class="wish">${canFix ? `<label><input type="checkbox" name="id" value="${esc(w.id)}"> ${esc(w.text)}</label>` : esc(w.text)} <span class="small">（${mark(w)}・${esc(formatDate(new Date(w.createdAt)))}）</span> <button class="btn sub sm" type="submit" name="del" value="${esc(w.id)}" formaction="${base}/delete">消す</button></li>`,
    )
    .join('');
  const make = canFix
    ? '<p><button class="btn" type="submit" formaction="' +
      base +
      '/make">選んだ要望をまとめて作る</button></p>'
    : `<div class="note">${FIXER_OFF}</div>`;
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
  canFix,
  notice = '',
  draft = '',
}) {
  const base = wishesLink(project.id);
  const p = wishesParts({ project, wishes, task, records, canFix }, true);
  const err = notice ? `<div class="err">${esc(notice)}</div>` : '';
  const page = layout({
    side: { here: 'wishes', project, from: base },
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
<div id="wsaved">${p.savedHtml}</div></details>
</div><div>
<details class="sec" open data-sec="going"><summary>進んでいる作業</summary>
<div id="wgoing">${p.goingHtml}</div><div id="wtask">${p.taskHtml}</div></details>
<details class="sec" open data-sec="done"><summary>済んだ要望</summary>
<div id="wdone">${p.doneHtml}</div></details>
<details class="sec" open data-sec="records"><summary>作業の記録</summary>
<div id="wrecords">${p.recordsHtml}</div></details>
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
