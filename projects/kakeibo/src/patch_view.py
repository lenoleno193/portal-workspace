p='view.js'
s=open(p).read()
def r(a,b,c=1):
    global s
    assert s.count(a)==c,(a,s.count(a))
    s=s.replace(a,b)
r("const header = (title) => (title ? `<p class=\"sub\"><a href=\"/menu\">${esc(title)}</a></p>` : '');",
"""// 上の行：アプリ名（メニューへ）と、いま見ている人（人を選ぶ画面へ）
const header = (title, person) => {
  if (!title) return '';
  const who = person ? `　／　<a class="who" href="/people">いま：${esc(person.name)}</a>` : '';
  return `<p class="sub"><a href="/menu">${esc(title)}</a>${who}</p>`;
};""")
r("export function listPage({ title, items, query = '', category = '', error, partial = false }) {","export function listPage({\n  title,\n  person,\n  items,\n  query = '',\n  category = '',\n  error,\n  partial = false,\n}) {")
r("`${header(title)}<h1>一覧</h1>","`${header(title, person)}<h1>一覧</h1>")
r("export function formPage({\n  title,\n","export function formPage({\n  title,\n  person,\n")
r("`${header(title)}<h1>${esc(heading)}</h1>","`${header(title, person)}<h1>${esc(heading)}</h1>")
r("export function itemPage({ title, items, id, error }) {","export function itemPage({ title, person, items, id, error }) {")
r("`${header(title)}<div class=\"row\"><a class=\"btn\" href=\"${esc(back)}\">戻る</a></div>\n<h1>${tag(it)}","`${header(title, person)}<div class=\"row\"><a class=\"btn\" href=\"${esc(back)}\">戻る</a></div>\n<h1>${tag(it)}")
r("export function linkPage({ title, items, id, error }) {","export function linkPage({ title, person, items, id, error }) {")
r("`${header(title)}<h1>${esc(it.name)}の紐づけ</h1>","`${header(title, person)}<h1>${esc(it.name)}の紐づけ</h1>")
r("export function deletePage({ title, items, id }) {","export function deletePage({ title, person, items, id }) {")
r("`${header(title)}<h1>${esc(it.name)}を削除します</h1>","`${header(title, person)}<h1>${esc(it.name)}を削除します</h1>")
r("export const messagePage = (title, msg, back = '/list') =>","export const messagePage = (title, msg, back = '/list', person = null) =>")
r("`${header(title)}<h1>${esc(msg)}</h1>","`${header(title, person)}<h1>${esc(msg)}</h1>")
r("<a class=\"btn main\" href=\"/menu\">はじめる</a>","<a class=\"btn main\" href=\"/people\">はじめる</a>")
r("export function menuPage({ title }) {","export function menuPage({ title, person }) {")
r("`<h1>${esc(title)}</h1>\n<nav class=\"menu\">","`${header(title, person)}<h1>${esc(title)}</h1>\n<nav class=\"menu\">")
s+='''
// 人を選ぶ画面：人の名前（押すとその人のメニューへ）・編集・削除、人を追加
export function peoplePage({ title, people, counts = {}, error }) {
  const rows = people
    .map(
      (p) => `<li class="card person">
<form method="post" action="/people/${esc(p.id)}/select"><button class="main">${esc(p.name)}</button></form>
<div class="sub">項目 ${esc(counts[p.id] ?? 0)} 件</div>
<div class="row"><a class="btn" href="/people/${esc(p.id)}/edit">編集</a><a class="btn danger" href="/people/${esc(p.id)}/delete">削除</a></div>
</li>`,
    )
    .join('');
  const list = people.length
    ? `<ul class="tree">${rows}</ul>`
    : '<div class="card sub">まだ誰もいません。「人を追加」から始められます。</div>';
  return layout(
    `人を選ぶ - ${title}`,
    `${header(title)}<h1>人を選ぶ</h1>${errBox(error)}${list}
<div class="row"><a class="btn main" href="/people/new">人を追加</a><a class="btn" href="/">戻る</a></div>`,
  );
}

// 人の追加・名前の変更
export function personFormPage({ title, heading, action, name = '', submit, error }) {
  return layout(
    `${heading} - ${title}`,
    `${header(title)}<h1>${esc(heading)}</h1>${errBox(error)}
<form method="post" action="${esc(action)}" class="card">
<label for="name">名前</label>
<input id="name" name="name" required maxlength="30" value="${esc(name)}">
<div class="row"><button class="main">${esc(submit)}</button><a class="btn" href="/people">戻る</a></div>
</form>`,
  );
}

// 人の削除の確認：消える項目の数を出す。項目がある人は、名前を入れ直してもらう
export function personDeletePage({ title, person, count, error }) {
  const confirm = count
    ? `<label for="confirm">確認のため、名前「${esc(person.name)}」を入れてください</label>
<input id="confirm" name="confirm" autocomplete="off" required>`
    : '';
  return layout(
    `削除 - ${title}`,
    `${header(title)}<h1>${esc(person.name)}を削除します</h1>${errBox(error)}
<form method="post" action="/people/${esc(person.id)}/delete" class="card">
<p>この人と、その人の項目（${esc(count)} 件）をまとめて削除します。元には戻せません。</p>
${confirm}
<div class="row"><button class="danger">削除</button><a class="btn" href="/people">戻る</a></div>
</form>`,
  );
}
'''
open(p,'w').write(s)
