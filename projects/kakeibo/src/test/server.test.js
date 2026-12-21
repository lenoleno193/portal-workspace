// 実際の server.js を起動して確かめる（APP_DATA_DIR が無ければ起動しない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

test('APP_DATA_DIR が無ければ、終了コード 1 で起動しない', async () => {
  const env = { ...process.env };
  delete env.APP_DATA_DIR;
  const child = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: 'ignore' });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 1);
});

test('起動すると置き場ができ、/health が ok を返す', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'app-srv-'));
  const data = path.join(dir, 'data');
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), APP_DATA_DIR: data },
    stdio: 'ignore',
  });
  try {
    let body = '';
    for (let i = 0; i < 50 && body !== 'ok'; i++) {
      body = await fetch(`http://127.0.0.1:${port}/health`)
        .then((r) => r.text())
        .catch(() => '');
      if (body !== 'ok') await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(body, 'ok');
    assert.ok((await stat(data)).isDirectory());
    assert.deepEqual(await readdir(data), []); // サンプルは入らない
  } finally {
    child.kill();
    await new Promise((r) => child.on('exit', r));
    await rm(dir, { recursive: true, force: true });
  }
});
