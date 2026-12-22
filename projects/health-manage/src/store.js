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

// ---- 予約 ----

// 予約の同じ決まり：日付・時刻・出し手・診療科が同じ
// 同じ予約があれば足さず、内容のメモ（と元の画像）を新しいほうで上書きする。足したら 'added'、なければ 'duplicate'
export function saveAppointment(db, a) {
  const found = db
    .prepare(
      'SELECT id FROM appointments WHERE date = ? AND time = ? AND provider_id = ? AND department = ? ORDER BY id DESC LIMIT 1',
    )
    .get(a.date, a.time, a.providerId, a.department);
  if (found) {
    if (a.imageId === undefined || a.imageId === null) {
      db.prepare('UPDATE appointments SET note = ? WHERE id = ?').run(a.note, found.id);
    } else {
      db.prepare('UPDATE appointments SET note = ?, image_id = ?, visit_id = ? WHERE id = ?').run(
        a.note,
        a.imageId,
        a.visitId,
        found.id,
      );
    }
    return 'duplicate';
  }
  db.prepare(
    'INSERT INTO appointments (visit_id, date, time, provider_id, department, note, image_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(a.visitId, a.date, a.time, a.providerId, a.department, a.note, a.imageId ?? null);
  return 'added';
}

// 中身（予約・料金・検査結果）が空になった通院を消す
export function deleteEmptyVisits(db) {
  db.exec(
    `DELETE FROM visits WHERE id NOT IN (SELECT visit_id FROM appointments WHERE visit_id IS NOT NULL)
       AND id NOT IN (SELECT visit_id FROM fees WHERE visit_id IS NOT NULL)
       AND id NOT IN (SELECT visit_id FROM lab_results WHERE visit_id IS NOT NULL)
       AND id NOT IN (SELECT visit_id FROM medicines WHERE visit_id IS NOT NULL)`,
  );
}

// 予約を 1 件消す（元の画像・料金・採血は消さない）。消せたら true
export function deleteAppointment(db, id) {
  const n = Number(db.prepare('DELETE FROM appointments WHERE id = ?').run(id).changes);
  if (n > 0) deleteEmptyVisits(db);
  return n > 0;
}

// 同じ決まりの重複の組。extra は消す件数（いちばん新しい 1 件を残す）
export function findDuplicateAppointments(db) {
  return db
    .prepare(
      `SELECT COUNT(*) - 1 AS extra, date, time, department
         FROM appointments GROUP BY date, time, provider_id, department HAVING COUNT(*) > 1
        ORDER BY date, time`,
    )
    .all();
}

// 重複を 1 件にまとめる（残すのはいちばん新しい 1 件）。1 つのトランザクション。消した件数を返す
export function mergeDuplicateAppointments(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const removed = Number(
      db
        .prepare(
          `DELETE FROM appointments WHERE id NOT IN
             (SELECT MAX(id) FROM appointments GROUP BY date, time, provider_id, department)`,
        )
        .run().changes,
    );
    deleteEmptyVisits(db);
    db.exec('COMMIT');
    return removed;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
