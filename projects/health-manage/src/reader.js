// 画像 1 枚の読み取り：ラズパイの Claude Code（-p、JSON 出力）を呼び、決まった形の結果にする
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const TIMEOUT_MS = 5 * 60 * 1000;
export const defaultClaudeBin = path.join(os.homedir(), '.local', 'bin', 'claude');
export const KINDS = ['予約票', '採血結果', '処方箋', '領収書', 'お薬リスト', 'その他'];
export const JUDGEMENTS = ['高い', '低い', 'なし'];

const ERAS = { 令和: 2018, 平成: 1988, 昭和: 1925, 令: 2018, R: 2018, H: 1988, S: 1925 };

// 和暦・西暦の日付文字列を YYYY-MM-DD にする。読めなければ null
export function toIsoDate(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const pad = (n) => String(n).padStart(2, '0');
  const valid = (y, m, d) => {
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  };
  let m =
    /^(令和|平成|昭和|令|R|H|S)\s*(元|\d{1,2})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/i.exec(
      s,
    );
  if (m) {
    const year = ERAS[m[1].toUpperCase()] + (m[2] === '元' ? 1 : Number(m[2]));
    return valid(year, Number(m[3]), Number(m[4])) ? `${year}-${pad(m[3])}-${pad(m[4])}` : null;
  }
  m = /^(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/.exec(s);
  if (m && valid(Number(m[1]), Number(m[2]), Number(m[3]))) {
    return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  }
  return null;
}

// 日時（日付＋時刻）を { date, time } にする。時刻が無ければ time は ''
function toDateTime(value) {
  const date = toIsoDate(value);
  const t = typeof value === 'string' ? /(\d{1,2})\s*[:時]\s*(\d{2})?/.exec(value) : null;
  const time = t ? `${String(t[1]).padStart(2, '0')}:${t[2] ?? '00'}` : '';
  return { date, time };
}

// 写真を正しい向きにするために時計回りに回す角度（0・90・180・270）。読めなければ 0
export function normalizeRotate(v) {
  const n = Number(v);
  return [90, 180, 270].includes(n) ? n : 0;
}

const DASH_ONLY = /^[\s\-‐‑–—―−ーｰ－]+$/u;

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

function judgement(v) {
  const s = str(v).toUpperCase();
  if (s === '高い' || s === 'H' || s === 'HIGH') return '高い';
  if (s === '低い' || s === 'L' || s === 'LOW') return '低い';
  return 'なし';
}

// 読み取りの生の結果（JSON）を、決まった形に整える。形が足りなければ { ok: false, error }
export function normalizeResult(raw) {
  if (!raw || typeof raw !== 'object')
    return { ok: false, error: '結果が JSON の形ではありません' };
  const kind = KINDS.includes(raw.kind) ? raw.kind : null;
  if (!kind) return { ok: false, error: `紙の種類が読み取れません（${str(raw.kind)}）` };
  // 日付が読めなかったときは null のまま返す（確かめる画面で手入力する）
  const date = toIsoDate(str(raw.date));
  const provider = {
    name: str(raw.provider?.name),
    kind: str(raw.provider?.kind) || '病院',
  };
  const result = { ok: true, kind, date, provider, rotate: normalizeRotate(raw.rotate) };

  if (kind === '予約票' || kind === '領収書') {
    const list = Array.isArray(raw.appointments) ? raw.appointments : [];
    result.appointments = list.map((a) => {
      const { date: d, time } = toDateTime(str(a?.datetime ?? a?.date));
      return {
        date: d,
        time: str(a?.time) || time,
        department: str(a?.department),
        note: str(a?.note),
      };
    });
    result.fee = num(raw.fee);
  }
  if (kind === '採血結果') {
    const list = Array.isArray(raw.items) ? raw.items : [];
    // 値が「—」などの記号だけの項目（検査していない項目）は残さない
    result.items = list
      .map((i) => ({
        name: str(i?.name),
        value: str(i?.value),
        unit: str(i?.unit),
        low: num(i?.low),
        high: num(i?.high),
        judgement: judgement(i?.judgement),
      }))
      .filter((i) => !DASH_ONLY.test(i.value));
  }
  if (kind === '処方箋') {
    // 処方箋からは薬を保存しない（名前だけ控える）
    result.medicines = (Array.isArray(raw.medicines) ? raw.medicines : []).map((m) =>
      typeof m === 'object' && m ? str(m.name) : str(m),
    );
  }
  if (kind === 'お薬リスト') {
    result.prescriber = str(raw.prescriber);
    result.medicines = normalizeMedicines(raw.medicines);
  }
  return result;
}

// お薬リストの薬。名前のないものは捨て、2 ページに同じ薬が重なって写っていたら 1 つにする
export function normalizeMedicines(list) {
  const seen = new Set();
  const out = [];
  for (const m of Array.isArray(list) ? list : []) {
    const med = {
      name: str(m?.name),
      dose: str(m?.dose),
      usage: str(m?.usage),
      days: str(m?.days),
      effect: str(m?.effect),
      caution: str(m?.caution),
      effect_summary: str(m?.effect_summary),
      caution_summary: str(m?.caution_summary),
    };
    if (!med.name) continue;
    const key = [med.name, med.dose, med.usage].map((v) => v.normalize('NFKC')).join('\n');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(med);
  }
  return out;
}

// 返事の文章から JSON を 1 つ取り出す（コードの囲みや前置きがあっても拾う）
export function extractJson(text) {
  const t = String(text ?? '');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(t);
  const body = fenced ? fenced[1] : t;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

const SYSTEM =
  'あなたは、診察の紙（予約票・領収書・採血結果・処方箋・お薬リスト）の写真を読み取る係です。' +
  '写真は横向きやさかさまのことがあります。向きを自分で補って読んでください。' +
  '写真を正しい向きにするには時計回りに何度回せばよいか（0・90・180・270 のどれか）を rotate に入れる。' +
  '指定された画像ファイルを Read で開き、見えるとおりに読み取ってください。見えないものは作らず、空にします。' +
  '返事は JSON だけ（説明や囲みは付けない）。形：' +
  '{"kind":"予約票|採血結果|処方箋|領収書|お薬リスト|その他","date":"YYYY-MM-DD（和暦は西暦に直す。写っていなければ空）",' +
  '"provider":{"name":"病院・薬局の名前","kind":"病院|薬局|歯科"},' +
  '"appointments":[{"datetime":"YYYY-MM-DD HH:MM","department":"診療科","note":"内容"}],"fee":払った額の数字か null,' +
  '"items":[{"name":"項目名","value":"値","unit":"単位","low":基準値の下限か null,"high":基準値の上限か null,"judgement":"高い|低い|なし"}],' +
  '"prescriber":"処方元（病院・診療科。お薬リストのときだけ）",' +
  '"medicines":[処方箋のときは薬の名前の文字列。お薬リストのときは {"name":"薬の名前","dose":"1 回の量","usage":"飲み方（例：1 日 1 回 夕食後）","days":"日数","effect":"効き目の全文","effect_summary":"効き目の要約","caution":"注意事項の全文","caution_summary":"注意事項の要約"}],"rotate":0 か 90 か 180 か 270,"qr":{"found":true か false,"text":"QR コードの中身（読めたときだけ）"}}。' +
  'appointments と fee は予約票・領収書のとき（領収書の appointments は空）、items は採血結果のとき、medicines は処方箋・お薬リストのときだけ入れる。' +
  '金額は「払った額」（領収額合計・負担額）を数字にする。保険分を含めた「合計」（総額）は取らない。' +
  'お薬リストは kind を「お薬リスト」にし、薬ごとに name・dose・usage・days・effect を読む。' +
  'お薬リストは 2 ページ以上に分かれることがあり、1 枚の写真に 2 ページが写っていることもある。写っているページの薬を全部読む（同じ薬を二重に入れない）。' +
  'effect（効き目）と caution（注意事項）は、紙に書いてあるとおりの全文を写す。省いたり言い換えたりしない（改行は読みやすい位置でよい）。書いていない・読めない部分は空にする。作り足さない。' +
  'effect_summary と caution_summary は、それぞれの全文を 1〜2 文に短くまとめた要約。全文にないことは書かない。全文が空なら要約も空にする。' +
  'provider は薬局、prescriber は処方元（病院・診療科）、date は紙の日付。' +
  '処方箋と保険調剤明細書は薬の中身を読まない（保険調剤明細書は kind を「その他」にする）。' +
  '出し手の名前（病院名・薬局名）は provider.name に必ず入れる。採血結果で値が「—」だけの項目は items に入れない。' +
  '判定は紙に印刷された H（高い）・L（低い）の印に従い、印がなければ「なし」。';

// 薬の名前の見分け用：空白などの違いは同じとみなす
export const medicineKey = (name) =>
  String(name ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toLowerCase();

export function buildArgs({ imagePath, model = 'sonnet' }) {
  const abs = path.resolve(imagePath).split(path.sep).join('/');
  const prompt = `次の画像を読み取って、JSON だけを返してください：${abs}`;
  return [
    '-p',
    prompt,
    '--output-format',
    'json',
    '--model',
    model,
    '--append-system-prompt',
    SYSTEM,
    '--allowedTools',
    `Read(/${abs})`,
  ];
}

// claude の出力（JSON）を読む。{ ok, text } か { ok: false, error }
export function parseOutput({ code, stdout, stderr }) {
  let json = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    // JSON でなければ失敗として扱う
  }
  if (code !== 0 || !json || json.is_error === true) {
    const line = [json?.result, stderr, json ? '' : stdout]
      .join('\n')
      .split('\n')
      .find((l) => l.trim());
    return {
      ok: false,
      error: `呼び出しに失敗しました（終了コード ${code}）${line ? `：${line.slice(0, 200)}` : ''}`,
    };
  }
  return { ok: true, text: typeof json.result === 'string' ? json.result : '' };
}

function run(bin, args, { timeoutMs, env }) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stdout, stderr: err.message, timedOut });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', (err) => {
      stderr += err.message;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
  });
}

// 画像 1 枚を読み取る。{ ok, ...整えた結果, qr, seconds } か { ok: false, error, seconds }
export async function readImage(imagePath, { claudeBin, timeoutMs = TIMEOUT_MS, env, model } = {}) {
  const started = Date.now();
  const out = await run(
    claudeBin ?? process.env.CLAUDE_BIN ?? defaultClaudeBin,
    buildArgs({ imagePath, model }),
    { timeoutMs, env: env ?? process.env },
  );
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (out.timedOut) return { ok: false, error: '時間切れです', seconds };
  const parsed = parseOutput(out);
  if (!parsed.ok) return { ...parsed, seconds };
  const raw = extractJson(parsed.text);
  const result = normalizeResult(raw);
  if (!result.ok) return { ...result, seconds };
  if (result.kind === 'お薬リスト') {
    await fillBlankMedicines(result, (names) =>
      readMedicineFields(imagePath, names, { claudeBin, timeoutMs, env, model }),
    );
  }
  const qr = raw.qr && typeof raw.qr === 'object' ? raw.qr : {};
  return { ...result, qr: { found: qr.found === true, text: str(qr.text) }, seconds };
}

const DESCRIBE_SYSTEM =
  'あなたは、血液検査の項目の一般的な意味を短く説明する係です。' +
  '返事は JSON だけ（説明や囲みは付けない）。形：{"項目名":"短い説明"}。' +
  '説明は 1 文で、項目が何の目安かだけを書く（例：血の固まりにくさの目安。高いほど固まりにくい）。' +
  '自分の体の良し悪しの判断は書かない。知らない項目は空の文字列にする。';

export function buildDescribeArgs({ names, model = 'sonnet' }) {
  return [
    '-p',
    `次の検査項目それぞれの一般的な意味を説明してください：${JSON.stringify(names)}`,
    '--output-format',
    'json',
    '--model',
    model,
    '--append-system-prompt',
    DESCRIBE_SYSTEM,
  ];
}

// 返事の文章から { 項目名: 説明 } を取り出す。聞いた項目だけ、文字列だけを残す
export function parseDescriptions(text, names) {
  const raw = extractJson(text);
  const out = {};
  for (const n of names) out[n] = raw && typeof raw[n] === 'string' ? raw[n].trim() : '';
  return out;
}

// 項目ごとの短い意味を作る。失敗したら { ok: false, error }（登録の画面で手入力にする）
export async function describeItems(names, { claudeBin, timeoutMs = TIMEOUT_MS, env, model } = {}) {
  if (names.length === 0) return { ok: true, descriptions: {} };
  const out = await run(
    claudeBin ?? process.env.CLAUDE_BIN ?? defaultClaudeBin,
    buildDescribeArgs({ names, model }),
    { timeoutMs, env: env ?? process.env },
  );
  if (out.timedOut) return { ok: false, error: '時間切れです' };
  const parsed = parseOutput(out);
  if (!parsed.ok) return parsed;
  return { ok: true, descriptions: parseDescriptions(parsed.text, names) };
}

export const REFILL_TRIES = 2;
const FIELDS = ['effect', 'caution'];
const isBlank = (m) => FIELDS.some((f) => !m[f] || !m[`${f}_summary`]);

// 効き目・注意事項（全文か要約）が空の薬があれば、その薬の欄だけを AI に読み直してもらう（最大 REFILL_TRIES 回）
// readFields(names) は { ok, medicines } を返す。空の欄だけを埋め、読めている文は変えない
export async function fillBlankMedicines(result, readFields) {
  for (let i = 0; i < REFILL_TRIES; i++) {
    const blanks = result.medicines.filter(isBlank);
    if (blanks.length === 0) return;
    let got;
    try {
      got = await readFields(blanks.map((m) => m.name));
    } catch {
      return;
    }
    if (!got?.ok) continue;
    const byKey = new Map(got.medicines.map((m) => [medicineKey(m.name), m]));
    for (const m of blanks) {
      const n = byKey.get(medicineKey(m.name));
      if (!n) continue;
      for (const f of FIELDS) {
        // 全文が空のときは全文と要約を取り込む。全文があって要約だけ空のときは、同じ全文のときだけ要約を足す
        if (!m[f] && n[f]) {
          m[f] = n[f];
          m[`${f}_summary`] = n[`${f}_summary`];
        } else if (m[f] && !m[`${f}_summary`] && medicineKey(m[f]) === medicineKey(n[f])) {
          m[`${f}_summary`] = n[`${f}_summary`];
        }
      }
    }
  }
}

const FIELDS_SYSTEM =
  'あなたは、お薬リストの写真から、指定された薬の「効き目」と「注意事項」の欄だけを読み取る係です。' +
  '指定された画像ファイルを Read で開き、写真が横向きやさかさまでも向きを自分で補って読みます。' +
  '返事は JSON だけ（説明や囲みは付けない）。形：' +
  '{"medicines":[{"name":"薬の名前（聞かれたとおり）","effect":"効き目の全文","effect_summary":"効き目の要約","caution":"注意事項の全文","caution_summary":"注意事項の要約"}]}。' +
  '全文は、紙に書いてあるとおりの文を写す。省いたり言い換えたりしない（改行は読みやすい位置でよい）。' +
  '要約は、その全文を 1〜2 文に短くまとめた文で、全文にないことは書かない。' +
  '書いていない・読めない部分は空にする。作り足さない。聞かれた薬だけを返す。';

export function buildFieldsArgs({ imagePath, names, model = 'sonnet' }) {
  const abs = path.resolve(imagePath).split(path.sep).join('/');
  return [
    '-p',
    `次の画像のお薬リストから、これらの薬の効き目と注意事項だけを読み取って、JSON だけを返してください。画像：${abs} 薬：${JSON.stringify(names)}`,
    '--output-format',
    'json',
    '--model',
    model,
    '--append-system-prompt',
    FIELDS_SYSTEM,
    '--allowedTools',
    `Read(/${abs})`,
  ];
}

// 指定した薬の効き目・注意事項の欄だけを読む。{ ok, medicines } か { ok: false, error }
export async function readMedicineFields(
  imagePath,
  names,
  { claudeBin, timeoutMs = TIMEOUT_MS, env, model } = {},
) {
  const out = await run(
    claudeBin ?? process.env.CLAUDE_BIN ?? defaultClaudeBin,
    buildFieldsArgs({ imagePath, names, model }),
    { timeoutMs, env: env ?? process.env },
  );
  if (out.timedOut) return { ok: false, error: '時間切れです' };
  const parsed = parseOutput(out);
  if (!parsed.ok) return parsed;
  const raw = extractJson(parsed.text);
  if (!raw) return { ok: false, error: '結果が JSON の形ではありません' };
  const asked = new Set(names.map(medicineKey));
  return {
    ok: true,
    medicines: normalizeMedicines(raw.medicines).filter((m) => asked.has(medicineKey(m.name))),
  };
}
