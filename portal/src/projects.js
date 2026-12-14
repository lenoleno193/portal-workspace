// プロジェクトの読み取りと、資料（docs/）の安全な取り出し
import { readdir, stat, realpath } from 'node:fs/promises';
import path from 'node:path';

export const NAME_RE = /^[A-Za-z0-9_-]+$/;
export const PORTAL_ID = 'portal';
const DOC_EXT = new Set(['.html', '.md']);

function projectFor(repoDir, id) {
  if (id === PORTAL_ID) {
    return { id, title: 'ポータル', dir: path.join(repoDir, 'portal') };
  }
  return { id, title: id, dir: path.join(repoDir, 'projects', id) };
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
  return project;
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
