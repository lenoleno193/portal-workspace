// 試し実行の「まとめ」を作る（画像 1 枚につき 1 行）

const orDash = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));

// 読み取り結果 1 件を 1 行の文字列にする
export function summaryLine(r) {
  const seconds = typeof r.seconds === 'number' ? `${r.seconds}秒` : '—';
  if (!r.ok) {
    return `${orDash(r.file)} | 失敗 | 理由：${orDash(r.error)} | ${seconds}`;
  }
  const fee = typeof r.fee === 'number' ? `${r.fee}円` : '—';
  const appointments = Array.isArray(r.appointments) ? `${r.appointments.length}件` : '—';
  const items = Array.isArray(r.items) ? `${r.items.length}項目` : '—';
  return [
    orDash(r.file),
    '成功',
    `種類：${orDash(r.kind)}`,
    `日付：${orDash(r.date)}`,
    `出し手：${orDash(r.provider?.name)}`,
    `払った額：${fee}`,
    `予約：${appointments}`,
    `採血：${items}`,
    `薬：${r.kind === 'お薬リスト' && Array.isArray(r.medicines) ? `${r.medicines.length}種類` : '—'}`,
    `回転：${r.rotate ?? 0}度`,
    seconds,
  ].join(' | ');
}

// すべての結果から、まとめ全体の文字列を作る
export function buildSummary(results) {
  return ['===== まとめ =====', ...results.map(summaryLine)].join('\n');
}
