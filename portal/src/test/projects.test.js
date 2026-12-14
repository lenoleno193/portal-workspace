import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, utimes } from 'node:fs/promises';
import path from 'node:path';
import { makeEnv } from './helper.js';
import { listProjects, getProject, listDocs } from '../projects.js';

test('一覧：ポータルが先頭、.gitkeep や不正な名前は除く。資料の数と最終更新日', async () => {
  const env = await makeEnv();
  try {
    await mkdir(path.join(env.repoDir, 'projects', 'beta'));
    await mkdir(path.join(env.repoDir, 'projects', 'bad name'));
    await mkdir(path.join(env.repoDir, 'projects', '.hidden'));
    const docs = path.join(env.repoDir, 'projects', 'alpha', 'docs');
    await writeFile(path.join(docs, 'ignore.txt'), 'x');
    const old = new Date('2026-01-02T03:04:00');
    await utimes(path.join(docs, 'note.md'), old, old);
    const newer = new Date('2026-02-03T04:05:00');
    await utimes(path.join(docs, 'overview.html'), newer, newer);

    const list = await listProjects(env.repoDir);
    assert.deepEqual(
      list.map((p) => p.id),
      ['portal', 'alpha', 'beta'],
    );
    assert.equal(list[0].title, 'ポータル');
    assert.equal(list[1].docCount, 2);
    assert.equal(list[1].updated.getTime(), newer.getTime());
    assert.equal(list[2].docCount, 0);
    assert.equal(list[2].updated, null);

    assert.equal(await getProject(env.repoDir, 'bad name'), null);
    assert.equal(await getProject(env.repoDir, 'nothing'), null);
    const names = (await listDocs(list[1])).map((d) => d.name);
    assert.deepEqual(names, ['overview.html', 'note.md']);
  } finally {
    await env.cleanup();
  }
});

test('projects/ が無くてもエラーにならない', async () => {
  const env = await makeEnv();
  try {
    const list = await listProjects(path.join(env.root, 'empty'));
    assert.deepEqual(list, []);
  } finally {
    await env.cleanup();
  }
});
