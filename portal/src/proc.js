// 子プロセスを動かして、出力を集める（PM と直す担当、npm の実行で共通）
import { spawn } from 'node:child_process';

const MAX_OUTPUT = 4 * 1024 * 1024;

// .js なら node で動かす（テスト用の偽物のため）。Windows の .cmd は shell 経由
export function resolveCommand(bin, args) {
  if (/\.(c|m)?js$/i.test(bin))
    return { cmd: process.execPath, args: [bin, ...args], shell: false };
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
  return { cmd: bin, args, shell };
}

// control（{ child, cancelled, timedOut }）に、動いている子と中止・時間切れの印を入れる
// 戻り値は { code, stdout, stderr }。標準入力は閉じる
export function runCommand(bin, args, { cwd, env, timeoutMs, control = {} } = {}) {
  return new Promise((resolve) => {
    const r = resolveCommand(bin, args);
    let child;
    try {
      child = spawn(r.cmd, r.args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: r.shell,
      });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err.message) });
      return;
    }
    control.child = child;
    if (control.cancelled) child.kill(); // 起動の途中で中止が押されたとき
    let stdout = '';
    let stderr = '';
    const timer = timeoutMs
      ? setTimeout(() => {
          control.timedOut = true;
          child.kill();
        }, timeoutMs)
      : null;
    child.stdout.on('data', (c) => {
      if (stdout.length < MAX_OUTPUT) stdout += c;
    });
    child.stderr.on('data', (c) => {
      if (stderr.length < MAX_OUTPUT) stderr += c;
    });
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      control.child = null;
      resolve({ code, stdout, stderr });
    };
    child.on('error', (err) => {
      stderr += String(err.message);
      finish(-1);
    });
    child.on('close', (code) => finish(code ?? -1));
  });
}
