// 画面の動き（外の部品は使わない）
// 1. 一覧の検索：1 文字入れるごとに、木の部分だけを差し替える（ページは読み直さない）
// 2. 並び替え：行の右の ≡ を押さえて動かす。同じ親の中だけ。動かし終えたら保存する

const tree = document.getElementById('tree');
const box = document.getElementById('q');

if (tree && box) {
  let seq = 0;
  box.addEventListener('input', async () => {
    const mine = ++seq;
    const q = box.value.trim();
    const c = document.querySelector('#cats .chip.on')?.dataset.c ?? '';
    try {
      const res = await fetch(
        `/list?part=1&q=${encodeURIComponent(q)}&c=${encodeURIComponent(c)}`,
        {
          credentials: 'same-origin',
        },
      );
      if (!res.ok || mine !== seq) return;
      tree.innerHTML = await res.text();
    } catch {
      // つながらないときは、今の表示のまま
    }
  });
  // Enter で画面ごと読み直さない
  box.form.addEventListener('submit', (e) => e.preventDefault());
}

// ≡ を押しても、三角の開け閉めが動かないようにする
document.addEventListener('click', (e) => {
  if (e.target.closest('.grip')) e.preventDefault();
});

let drag = null;

const idsOf = (ul) => [...ul.children].filter((n) => n.dataset.id).map((n) => n.dataset.id);

document.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('.grip');
  if (!grip || drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const li = grip.closest('li.node');
  const ul = li?.parentElement;
  // data-parent が無い木（検索中）では、並び替えない
  if (!ul || ul.dataset.parent === undefined) return;
  e.preventDefault();
  drag = { li, ul, pointerId: e.pointerId, before: idsOf(ul) };
  li.classList.add('dragging');
});

document.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  e.preventDefault();
  const { li, ul } = drag;
  const others = [...ul.children].filter((n) => n !== li && n.dataset.id);
  const next = others.find((n) => {
    const r = n.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2;
  });
  const target = next ?? null;
  if (target !== li.nextElementSibling) ul.insertBefore(li, target);
});

async function finish(e, save) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const { li, ul, before } = drag;
  drag = null;
  li.classList.remove('dragging');
  const after = idsOf(ul);
  if (!save || after.join() === before.join()) return;
  try {
    const res = await fetch('/reorder', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ parentId: ul.dataset.parent, ids: after.join(',') }),
    });
    if (!res.ok) location.reload();
  } catch {
    location.reload();
  }
}

document.addEventListener('pointerup', (e) => finish(e, true));
document.addEventListener('pointercancel', (e) => finish(e, false));

// 入力画面：収入で分類が空のまま保存しようとしたら、画面の中で知らせる
const catForm = document.getElementById('category')?.form;
if (catForm) {
  const cat = catForm.elements.category;
  const kind = catForm.elements.kind;
  const msg = document.getElementById('category-error');
  const missing = () => kind?.value === 'income' && !cat.value.trim();
  catForm.addEventListener('submit', (e) => {
    if (!missing()) return;
    e.preventDefault();
    msg.hidden = false;
    cat.focus();
  });
  const clear = () => {
    if (!missing()) msg.hidden = true;
  };
  cat.addEventListener('input', clear);
  kind?.addEventListener('change', clear);
}
