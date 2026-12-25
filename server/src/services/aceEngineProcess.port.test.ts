// GH #483: a new engine that cannot bind its port must not be reported as a
// crash, and a stale engine still answering /health on that port must never be
// adopted as "back up".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';

function fakeChild(): any {
  const c: any = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.pid = 4242;
  c.exitCode = null;
  c.signalCode = null;
  c.kill = () => true;
  return c;
}

test('bind failure: no respawn, no adoption of the engine already on the port', async () => {
  // The "stale engine": answers /health the whole time.
  const srv = http.createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"status":"ok"}'); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  process.env.ACESTEPCPP_PORT = String(port);
  process.env.ACESTEPCPP_HOST = '127.0.0.1';
  process.env.ACESTEPCPP_EXE = process.execPath;   // only needs to exist

  const proc = await import('./aceEngineProcess.js');
  const state = await import('../engineState.js');
  const kids: any[] = [];
  proc.testHooks.spawn = (() => { const c = fakeChild(); kids.push(c); return c; }) as any;
  proc.testHooks.restartHealthTimeoutMs = 3000;
  proc.testHooks.lateReadyPollMs = 50;

  try {
    const restarted = proc.restartAceServer();
    const kid = kids[0];
    // The new engine loads, fails to bind, exits 1 — the stale one keeps answering.
    kid.stderr.emit('data', Buffer.from(`[Server] FATAL: cannot bind 127.0.0.1:${port}\n`));
    kid.exitCode = 1;
    kid.emit('exit', 1, null);
    assert.equal(await restarted, false, 'a dead child is not "back up" because something answers /health');
    await new Promise(r => setTimeout(r, 3500));   // past the 3 s crash-respawn timer
    assert.equal(kids.length, 1, 'a taken port is not a crash: no respawn');
    assert.equal(state.engineReady, false);
    assert.equal(state.engineFailed, true, 'the UI shows the engine error');
    assert.match(state.engineBootStatus, new RegExp(`port ${port} is already in use`));
  } finally {
    for (const k of kids) k.exitCode = 0;   // fake pid: never let stop reach taskkill
    await proc.stopAceServer('test over', 100);
    await new Promise<void>(r => srv.close(() => r()));
  }
});

test('shutdown: engine polls fail at once, as a cancel', async () => {
  const proc = await import('./aceEngineProcess.js');
  const { aceClient } = await import('./aceClient.js');
  proc.beginEngineShutdown();
  const t0 = Date.now();
  await assert.rejects(aceClient.pollJob('x'), /Cancelled: HOT-Step is shutting down/);
  assert.ok(Date.now() - t0 < 200, 'no retry against a closing port');
});
