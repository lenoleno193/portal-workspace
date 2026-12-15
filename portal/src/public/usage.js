// ヘッダーの使用率メーター：開いたときと 30 秒ごとに /usage を見て、数字・リング・欄を書き換える
// 取り直し中だけ 3 秒ごと。タブが隠れている間は見に行かない。通信やログインの失敗では前の表示を残す
(function () {
  const box = document.getElementById('usage');
  if (!box) return;
  let timer = null;

  function q(sel, root) {
    return (root || box).querySelector(sel);
  }

  function apply(d) {
    box.querySelector('summary').setAttribute('aria-label', d.aria);
    d.windows.forEach(function (w) {
      const g = q('.gauge[data-w=' + w.key + ']');
      const r = q('.urow[data-w=' + w.key + ']');
      if (!g || !r) return;
      g.className = 'gauge lv-' + w.level + (w.num.length > 2 ? ' wide' : '');
      r.className = 'urow lv-' + w.level;
      q('.fill', g).setAttribute('stroke-dasharray', w.fill + ' 100');
      q('[data-f=num]', g).textContent = w.num;
      q('[data-f=left]', g).textContent = w.left;
      q('[data-f=bar]', r).style.width = w.fill + '%';
      q('[data-f=used]', r).textContent = w.used;
      q('[data-f=reset]', r).textContent = w.reset;
    });
    q('[data-f=note]').textContent = d.note;
    const err = q('[data-f=error]');
    err.textContent = d.error;
    err.hidden = !d.error;
    q('[data-f=refresh]').disabled = d.refreshing;
  }

  function schedule(refreshing) {
    clearTimeout(timer);
    timer = setTimeout(poll, refreshing ? 3000 : 30000);
  }

  function handle(res) {
    const type = res.headers.get('Content-Type') || '';
    if (!res.ok || type.indexOf('json') < 0) throw new Error('no json'); // ログイン切れなど
    return res.json().then(function (d) {
      apply(d);
      schedule(d.refreshing);
    });
  }

  function poll() {
    clearTimeout(timer);
    if (document.hidden) return; // 戻ったときに、すぐ見に行く
    fetch('/usage', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(handle)
      .catch(function () {
        schedule(false);
      });
  }

  const btn = q('[data-f=refresh]');
  btn.hidden = false;
  btn.addEventListener('click', function () {
    btn.disabled = true;
    fetch('/usage/refresh', { method: 'POST', credentials: 'same-origin' })
      .then(handle)
      .catch(function () {
        btn.disabled = false;
      });
  });

  box.addEventListener('toggle', function () {
    if (box.open) poll();
  });
  // 外を押す・Esc で閉じる
  document.addEventListener('click', function (e) {
    if (box.open && !box.contains(e.target)) box.open = false;
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && box.open) {
      box.open = false;
      box.querySelector('summary').focus();
    }
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) poll();
  });
  poll();
})();
