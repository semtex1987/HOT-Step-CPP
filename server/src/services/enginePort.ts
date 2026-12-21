// enginePort.ts — who holds the engine port, and whether we may take it back.
//
// A HOT-Step server that died without stopping its engine (a hard kill, or a
// quit that exited before a busy engine honoured SIGTERM) leaves ace-server
// running and listening (GH #483). The next server's engine then cannot bind,
// and anything that probes the port talks to the stale engine instead.
//
// Before spawning, the engine process manager asks who listens on the port:
//   nobody                          spawn as usual
//   an ace-server whose parent is   an orphan from an earlier session: kill it,
//   gone or is not node             wait for the port, then spawn
//   an ace-server under a live      another running HOT-Step owns it: refuse
//   node process
//   anything else                   refuse, naming the PID and program
//
// Synchronous on purpose: start() is synchronous and runs only at boot,
// restart and crash respawn. The lookup is one netstat/lsof call when the port
// is free; the per-process detail runs only when something holds it.

import { execSync } from 'child_process';
import path from 'path';

export interface PortOwner {
  pid: number;
  /** Executable name, e.g. "ace-server.exe"; '' when it could not be read. */
  name: string;
  parentPid: number | null;
  /** Parent's executable name; null when the parent is gone (or its PID was reused). */
  parentName: string | null;
}

export type PortClaim =
  | { ok: true; replaced?: PortOwner }
  | { ok: false; owner: PortOwner | null; reason: string };

/** PIDs listening on `port` in `netstat -ano` output (Windows). */
export function parseNetstatListeners(out: string, port: number): number[] {
  const pids = new Set<number>();
  for (const line of out.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    // TCP  127.0.0.1:8085  0.0.0.0:0  LISTENING  1234
    // The state word is localised ("ABHÖREN"); a listener is the row whose remote port is 0.
    if (cols.length < 5 || cols[0].toUpperCase() !== 'TCP' || !/:0$/.test(cols[2])) continue;
    if (!cols[1].endsWith(`:${port}`)) continue;
    const pid = Number(cols[4]);
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

const isAceServer = (name: string) => /^ace-server(\.exe)?$/i.test(path.basename(name));
const isNode = (name: string | null) => !!name && /^node(\.exe)?$/i.test(path.basename(name));

/** True when `owner` is an ace-server left behind by a server that is gone. */
export function isOrphanedEngine(owner: PortOwner): boolean {
  return isAceServer(owner.name) && !isNode(owner.parentName);
}

export function describeOwner(owner: PortOwner): string {
  return `PID ${owner.pid}${owner.name ? ` (${path.basename(owner.name)})` : ''}`;
}

const run = (cmd: string) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 });

function listenerPids(port: number): number[] {
  try {
    if (process.platform === 'win32') return parseNetstatListeners(run('netstat -ano'), port);
    return run(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`).split(/\s+/).map(Number).filter(n => Number.isInteger(n) && n > 0);
  } catch (err: any) {
    // lsof exits 1 when nothing listens. Anything else: no lsof (minimal
    // Linux), so ask ss; failing both, we cannot tell and the bind check stays.
    if (err?.status === 1 || process.platform === 'win32') return [];
    try {
      return [...run(`ss -ltnpH sport = :${port}`).matchAll(/pid=(\d+)/g)].map(m => Number(m[1]));
    } catch {
      return [];
    }
  }
}

function ownerDetails(pid: number): PortOwner {
  const owner: PortOwner = { pid, name: '', parentPid: null, parentName: null };
  try {
    if (process.platform === 'win32') {
      // A parent created after the child is a reused PID, so the real parent is gone.
      const out = run(
        'powershell -NoProfile -NonInteractive -Command ' +
        `"$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { ` +
        `$q = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $p.ParentProcessId); ` +
        `$n = if ($q -and $q.CreationDate -le $p.CreationDate) { $q.Name } else { '' }; ` +
        `$p.Name + '|' + $p.ParentProcessId + '|' + $n }"`,
      ).trim();
      const [name, ppid, parentName] = out.split('|');
      owner.name = name ?? '';
      owner.parentPid = Number(ppid) || null;
      owner.parentName = parentName || null;
    } else {
      const m = /^\s*(\d+)\s+(.+)$/.exec(run(`ps -o ppid=,comm= -p ${pid}`).trim());
      if (m) {
        owner.parentPid = Number(m[1]);
        owner.name = m[2].trim();
        // PPID 1 is init/launchd: the parent that started it has exited.
        if (owner.parentPid > 1) owner.parentName = run(`ps -o comm= -p ${owner.parentPid}`).trim() || null;
      }
    }
  } catch { /* gone, or unreadable: the caller treats the owner as unknown */ }
  return owner;
}

/** The process listening on `port`, or null when nothing does (or we cannot tell). */
export function findPortOwner(port: number): PortOwner | null {
  const pids = listenerPids(port).filter(p => p !== process.pid);
  return pids.length ? ownerDetails(pids[0]) : null;
}

function killPid(pid: number): void {
  try {
    if (process.platform === 'win32') run(`taskkill /PID ${pid} /T /F`);
    else process.kill(pid, 'SIGKILL');
  } catch { /* already gone */ }
}

const sleepSync = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

export interface PortDeps {
  findPortOwner(port: number): PortOwner | null;
  killPid(pid: number): void;
  sleepSync(ms: number): void;
}
export const portDeps: PortDeps = { findPortOwner, killPid, sleepSync };

/**
 * Make `port` free for a new engine. Replaces an orphaned ace-server; refuses
 * anything else with a reason that names the holder.
 */
export function claimEnginePort(port: number, deps: PortDeps = portDeps, waitMs = 5000): PortClaim {
  const owner = deps.findPortOwner(port);
  if (!owner) return { ok: true };
  if (!isOrphanedEngine(owner)) {
    const reason = isAceServer(owner.name)
      ? `Port ${port} is in use by another running HOT-Step's engine (${describeOwner(owner)}, ` +
        `server PID ${owner.parentPid}). Close that copy, or set a different engine port.`
      : `Port ${port} is in use by ${describeOwner(owner)}. Close that program, or set a different engine port.`;
    return { ok: false, owner, reason };
  }
  deps.killPid(owner.pid);
  // ponytail: blocks the event loop up to waitMs, only when an orphan was found at spawn.
  for (const until = Date.now() + waitMs; Date.now() < until; deps.sleepSync(200)) {
    if (deps.findPortOwner(port)?.pid !== owner.pid) return { ok: true, replaced: owner };
  }
  return { ok: false, owner, reason: `Port ${port} is still held by a stale engine (${describeOwner(owner)}) that would not exit.` };
}
