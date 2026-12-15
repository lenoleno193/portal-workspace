// プロジェクトの読み取りと、資料（docs/）の安全な取り出し
import { readdir, stat, realpath, readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

export const NAME_RE = /^[A-Za-z0-9_-]+$/;
export const PORTAL_ID = 'portal';

// このプロジェクトで直す担当を使えるか。いまはポータルだけ（あとで project.json の設定で広げる）
export const canUseFixer = (id) => id === PORTAL_ID;
const DOC_EXT = new Set(['.html', '.md']);

function projectFor(repoDir, id) {
  if (id === PORTAL_ID) {
    return { id, title: 'ポータル', dir: path.join(repoDir, 'portal') };
  }
  return { id, title: id, dir: path.join(repoDir, 'projects', id) };
}

// project.json の表示名。無い・壊れている・空のときは null
async function readTitle(dir) {
  try {
    const data = JSON.parse(await readFile(path.join(dir, 'project.json'), 'utf8'));
    const t = typeof data?.title === 'string' ? data.title.trim() : '';
    return t || null;
  } catch {
    return null;
  }
}

async function withTitle(project) {
  if (project.id === PORTAL_ID) return project;
  return { ...project, title: (await readTitle(project.dir)) ?? project.title };
}

async function isDir(p) {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

// docs/ の直下にある .html と .md を、更新日つきで返す（新しい順）
export async function listDocs(project) {
  const docsDir = path.join(project.dir, 'docs');
  let names;
  try {
    names = await readdir(docsDir);
  } catch {
    return [];
  }
  const docs = [];
  for (const name of names) {
    if (name.startsWith('.') || !DOC_EXT.has(path.extname(name).toLowerCase())) continue;
    try {
      const st = await stat(path.join(docsDir, name));
      if (st.isFile()) docs.push({ name, mtime: st.mtime });
    } catch {
      // 読めないものは飛ばす
    }
  }
  docs.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
  return docs;
}

async function summarize(project) {
  project = await withTitle(project);
  const docs = await listDocs(project);
  const updated = docs.length ? docs[0].mtime : null;
  return { ...project, docCount: docs.length, updated };
}

// 一覧：ポータルが先頭、その後は projects/ の下のフォルダを名前順
export async function listProjects(repoDir) {
  const result = [];
  const portal = projectFor(repoDir, PORTAL_ID);
  if (await isDir(portal.dir)) result.push(await summarize(portal));
  let names = [];
  try {
    names = await readdir(path.join(repoDir, 'projects'));
  } catch {
    // projects/ が無ければ空
  }
  names.sort();
  for (const name of names) {
    if (name === PORTAL_ID || !NAME_RE.test(name)) continue;
    const project = projectFor(repoDir, name);
    if (await isDir(project.dir)) result.push(await summarize(project));
  }
  return result;
}

export async function getProject(repoDir, id) {
  if (!NAME_RE.test(id)) return null;
  const project = projectFor(repoDir, id);
  if (!(await isDir(project.dir))) return null;
  return withTitle(project);
}

export function isInside(root, target) {
  return target === root || target.startsWith(root + path.sep);
}

// docs/ の中のファイルの本当の場所を返す。外に出るもの・無いものは null
// segments は URL の各区切り（まだ戻していないもの）
export async function resolveDocFile(project, rawSegments) {
  if (rawSegments.length === 0) return null;
  const segments = [];
  for (const raw of rawSegments) {
    let seg;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (
      seg === '' ||
      seg === '.' ||
      seg === '..' ||
      seg.includes('/') ||
      seg.includes('\\') ||
      seg.includes('\0') ||
      seg.includes(':') ||
      seg.startsWith('.')
    ) {
      return null;
    }
    segments.push(seg);
  }
  try {
    const projectReal = await realpath(project.dir);
    const docsReal = await realpath(path.join(project.dir, 'docs'));
    if (!isInside(projectReal, docsReal)) return null;
    const fileReal = await realpath(path.join(docsReal, ...segments));
    if (!isInside(docsReal, fileReal) || fileReal === docsReal) return null;
    if (!(await stat(fileReal)).isFile()) return null;
    return fileReal;
  } catch {
    return null;
  }
}

// ---- プロジェクトを起こす ----
export const NEW_NAME_RE = /^[a-z][a-z0-9-]{1,39}$/;
export const MAX_TITLE = 40;
export const MAX_IDEA = 2000;

// 入力を確かめる。問題があれば { error }、よければ { name, title, idea }
export async function validateNewProject(repoDir, input) {
  const name = String(input.name ?? '').trim();
  const title = String(input.title ?? '').trim();
  const idea = String(input.idea ?? '')
    .replace(/\r\n/g, '\n')
    .trim();
  if (!NEW_NAME_RE.test(name)) {
    return {
      error:
        'フォルダ名は、英小文字・数字・ハイフンだけで、先頭は英小文字、2〜40 文字にしてください（例：step-dojo）',
    };
  }
  if (name === PORTAL_ID) return { error: '「portal」は使えません。ほかの名前にしてください' };
  if (await isDir(path.join(repoDir, 'projects', name))) {
    return { error: `「${name}」はもうあります。ほかの名前にしてください` };
  }
  if (title.length < 1 || title.length > MAX_TITLE) {
    return { error: `表示名は 1〜${MAX_TITLE} 文字で入れてください` };
  }
  if (idea.length > MAX_IDEA) {
    return { error: `思いつきは ${MAX_IDEA} 文字までです（いま ${idea.length} 文字）` };
  }
  return { name, title, idea };
}

// フォルダと 2 つのファイルを作る（src/ は作らない）。同じ名前が先にできていたら { exists: true }
export async function createProjectFiles(repoDir, { name, title }, now = new Date()) {
  const dir = path.join(repoDir, 'projects', name);
  await mkdir(path.join(repoDir, 'projects'), { recursive: true });
  try {
    await mkdir(dir);
  } catch (err) {
    if (err.code === 'EEXIST') return { exists: true };
    throw err;
  }
  try {
    await mkdir(path.join(dir, 'docs'));
    await writeFile(
      path.join(dir, 'project.json'),
      JSON.stringify({ title, createdAt: now.toISOString() }, null, 2) + '\n',
      'utf8',
    );
    await writeFile(path.join(dir, 'docs', '.gitkeep'), '');
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
  return { exists: false, dir };
}

export const removeProjectDir = (dir) => rm(dir, { recursive: true, force: true });
