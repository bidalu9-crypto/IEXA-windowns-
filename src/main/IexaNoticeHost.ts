import { spawn, ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createServer, Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'node:fs';
import type { AppearanceSettings } from './appearance/AppearanceSchema';

type Kind = 'agent' | 'natural';
type Notice = { seq: number; kind: Kind; body: string; noticeTheme: AppearanceSettings['noticeTheme'] };
const resources = path.resolve(__dirname, '../../resources');
let seq = 0, socket: Socket | undefined;
let stopHelper: (() => void) | undefined;
const pending = new Map<number, { notice: Notice; fallback?: () => void; deadline?: NodeJS.Timeout }>();
function finish(id: number, ok: boolean) {
  const item = pending.get(id); if (!item) return;
  pending.delete(id); clearTimeout(item.deadline);
  if (!ok) item.fallback?.();
}
function attach(executable: string) {
  // Electron's GUI subsystem on Windows does not reliably inherit stdin/stdout.
  // Use a fresh local named pipe, never an HTTP endpoint or command-line message text.
  const address = '\\\\.\\pipe\\iexa-notice-' + randomUUID();
  let child: ChildProcess | undefined;
  const server = createServer(s => {
    if (stopHelper !== stop || socket) { s.destroy(); return; }
    socket = s; server.close(); s.unref();
    s.on('error', stop); s.on('close', stop);
    createInterface({ input: s }).on('line', line => {
      try { const ack = JSON.parse(line); if (socket === s) finish(ack.seq, ack.ok === true); }
      catch { /* A partial frame on shutdown is not a receipt. */ }
    });
    for (const { notice } of pending.values()) s.write(JSON.stringify(notice) + '\n');
  });
  function stop() {
    if (stopHelper !== stop) return;
    stopHelper = undefined;
    socket?.destroy(); socket = undefined;
    if (server.listening) server.close();
    if (child && child.exitCode === null && !child.killed) child.kill();
    for (const id of [...pending.keys()]) finish(id, false);
  }
  stopHelper = stop;
  server.on('error', stop);
  server.listen(address, () => {
    if (stopHelper !== stop) { server.close(); return; }
    const env = { ...process.env, IEXA_NOTICE_PIPE: address }; delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE;
    try {
      child = spawn(executable, [path.join(resources, 'notice-helper.cjs')], { env, stdio: 'ignore', windowsHide: true });
      child.once('error', stop); child.once('exit', stop); child.unref();
    } catch { stop(); }
  });
  server.unref();
}

/** true = accepted for desktop display. Chat never waits for a window to load. */
export function showIexaNotice(kind: Kind, body: string, noticeTheme: Notice['noticeTheme'], onFailure?: () => void): boolean {
  if (process.platform !== 'win32' || process.env.IEXA_HEADLESS === '1' || !body) return false;
  const id = ++seq, notice: Notice = { seq: id, kind, body: body.slice(0, 4096), noticeTheme };
  if (pending.size === 5) finish(pending.keys().next().value!, true);
  pending.set(id, { notice, fallback: onFailure });
  try {
    if (process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE) {
      require(path.join(resources, 'notice-window.cjs')).show(notice, () => finish(id, true), () => finish(id, false));
    } else {
      if (!stopHelper) {
        const exe = require('electron'); // HTTP-only installations can fall back to the page.
        if (typeof exe !== 'string' || !fs.existsSync(exe)) throw Error('missing Electron runtime');
        attach(exe);
      } else socket?.write(JSON.stringify(notice) + '\n');
    }
    const item = pending.get(id);
    if (item) { item.deadline = setTimeout(() => { if (stopHelper) stopHelper(); else finish(id, false); }, 12000); item.deadline.unref(); }
    return true;
  } catch { finish(id, true); return false; }
}
