// データベースの読み書きの共通部分（db は openDb が返したもの）

// 検査項目の名前をくらべるための形：全角・半角をそろえ、小文字にし、空白・記号を除く
export function normalizeName(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_.・,/()（）]/g, '');
}

export const PROVIDER_KINDS = ['病院', '薬局', '歯科', 'その他'];

export function listProviders(db) {
  return db.prepare('SELECT id, name, kind FROM providers ORDER BY id').all();
}

export function findProviderByName(db, name) {
  const key = normalizeName(name);
  return listProviders(db).find((p) => normalizeName(p.name) === key) ?? null;
}

export function getOrCreateProvider(db, name, kind) {
  const found = findProviderByName(db, name);
  if (found) return found.id;
  return Number(
    db.prepare('INSERT INTO providers (name, kind) VALUES (?, ?)').run(name.trim(), kind)
      .lastInsertRowid,
  );
}

// 同じ日付の画像・予約・料金をまとめる「通院」
export function getOrCreateVisit(db, date) {
  const row = db.prepare('SELECT id FROM visits WHERE date = ?').get(date);
  if (row) return row.id;
  return Number(db.prepare('INSERT INTO visits (date) VALUES (?)').run(date).lastInsertRowid);
}

// テンプレート：出し手の名前と紙の種類で探す。fields は読み込んで返す
export function findTemplate(db, providerName, paperKind) {
  const p = findProviderByName(db, providerName);
  if (!p) return null;
  const row = db
    .prepare(
      'SELECT id, provider_id, paper_kind, fields FROM templates WHERE provider_id = ? AND paper_kind = ?',
    )
    .get(p.id, paperKind);
  return row ? toTemplate(row, p) : null;
}

export function toTemplate(row, provider) {
  let fields = [];
  try {
    fields = JSON.parse(row.fields);
  } catch {
    fields = [];
  }
  return {
    id: row.id,
    providerId: row.provider_id,
    providerName: provider.name,
    providerKind: provider.kind,
    paperKind: row.paper_kind,
    fields: Array.isArray(fields) ? fields.filter((f) => f && typeof f === 'object') : [],
  };
}

export function listTemplates(db) {
  return db
    .prepare(
      'SELECT t.id, t.provider_id, t.paper_kind, t.fields, p.name AS pname, p.kind AS pkind FROM templates t JOIN providers p ON p.id = t.provider_id ORDER BY t.id',
    )
    .all()
    .map((r) => toTemplate(r, { name: r.pname, kind: r.pkind }));
}

export const hasField = (template, column) => template.fields.some((f) => f.column === column);

export function listLabItems(db) {
  return db
    .prepare('SELECT id, name, unit, description, aliases FROM lab_items ORDER BY id')
    .all()
    .map((r) => ({ ...r, aliases: parseList(r.aliases) }));
}

function parseList(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

// 名前（または別の書き方）が同じ検査項目
export function findLabItem(items, name) {
  const key = normalizeName(name);
  if (!key) return null;
  return items.find((i) => [i.name, ...i.aliases].some((n) => normalizeName(n) === key)) ?? null;
}

// 「同じ検査かもしれない」候補：片方がもう片方を含む（2 文字以上）。完全に同じものは含めない
export function similarLabItems(items, name) {
  const key = normalizeName(name);
  if (key.length < 2) return [];
  return items.filter((i) => {
    const names = [i.name, ...i.aliases].map(normalizeName);
    if (names.includes(key)) return false;
    return names.some((n) => n.length >= 2 && (n.includes(key) || key.includes(n)));
  });
}
