// PM が書き換えた資料フォルダだけを、コミットして push する
import { execFile } from 'node:child_process';

// 同時に git を触ると index.lock で失敗するので、1 つずつ順番に行う
let queue = Promise.resolve();

export function git(repoDir, args) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      { cwd: repoDir, windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) =>
        resolve({ ok: !error, stdout: stdout ?? '', stderr: stderr ?? '' }),
    );
  });
}

const firstLine = (s) =>
  s
    .trim()
    .split('\n')
    .find((l) => l.trim()) ?? '';

async function run(repoDir, name, docsRel, push) {
  const st = await git(repoDir, ['status', '--porcelain', '--', docsRel]);
  if (!st.ok) return `資料の変更を確かめられませんでした：${firstLine(st.stderr)}`;
  const files = st.stdout
    .split('\n')
    .filter((l) => l.trim())
    .map((l) =>
      l
        .slice(3)
        .replace(/^.* -> /, '')
        .replace(/^"|"$/g, ''),
    )
    .map((f) => f.split('/').pop());
  if (files.length === 0) return null;

  const add = await git(repoDir, ['add', '--', docsRel]);
  if (!add.ok) return `資料の記録（add）に失敗しました：${firstLine(add.stderr)}`;
  // パスを付けて、資料フォルダの外の変更が入らないようにする
  const commit = await git(repoDir, ['commit', '-m', `[${name}] PM が資料を更新`, '--', docsRel]);
  if (!commit.ok) {
    return `資料の記録（commit）に失敗しました：${firstLine(commit.stderr || commit.stdout)}`;
  }
  const list = files.join('、');
  if (!push) return `資料を更新しました：${list}（push はしていません）`;
  const pushed = await git(repoDir, ['push']);
  if (!pushed.ok) {
    return `資料を更新しました：${list}。ただし push に失敗しました：${firstLine(pushed.stderr)}`;
  }
  return `資料を更新しました：${list}`;
}

// 変わりが無ければ null、あれば会話に添える 1 行を返す
export function writeBack({ repoDir, name, docsRel, push }) {
  const job = queue.then(() => run(repoDir, name, docsRel, push));
  queue = job.catch(() => {});
  return job;
}

// 新しいプロジェクトの project.json と docs/.gitkeep だけを commit（と push）する
// 同じ順番待ちを使うので、PM の書き戻しと同時には git を触らない
// 失敗したら index に足したものを戻して { ok: false, error } を返す（フォルダの片づけは呼んだ側）
async function runNewProject(repoDir, name, push) {
  const rel = `projects/${name}`;
  const files = [`${rel}/project.json`, `${rel}/docs/.gitkeep`];
  const add = await git(repoDir, ['add', '--', ...files]);
  if (!add.ok) return { ok: false, error: `記録（add）に失敗しました：${firstLine(add.stderr)}` };
  const commit = await git(repoDir, ['commit', '-m', `[${name}] プロジェクトを起こす`, '--', rel]);
  if (!commit.ok) {
    await git(repoDir, ['reset', '-q', '--', ...files]);
    return {
      ok: false,
      error: `記録（commit）に失敗しました：${firstLine(commit.stderr || commit.stdout)}`,
    };
  }
  if (!push) return { ok: true, pushError: '' };
  const pushed = await git(repoDir, ['push']);
  return {
    ok: true,
    pushError: pushed.ok ? '' : firstLine(pushed.stderr) || 'push に失敗しました',
  };
}

export function commitNewProject({ repoDir, name, push }) {
  const job = queue.then(() => runNewProject(repoDir, name, push));
  queue = job.catch(() => {});
  return job;
}

// 作業の枝のマージなど、ほかの場所からも同じ順番待ちを通して git を触る
// fn は、その順番が来たときに動く。複数の git をまとめて 1 つの順番にできる
export function inGitQueue(fn) {
  const job = queue.then(fn);
  queue = job.catch(() => {});
  return job;
}
