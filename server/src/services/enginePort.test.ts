// Engine port pre-flight (GH #483): replace an orphaned engine, refuse anything else.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimEnginePort, isOrphanedEngine, parseNetstatListeners, type PortOwner } from './enginePort.js';

test('netstat: listeners on the port only, any locale', () => {
  const out = [
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    127.0.0.1:8085         0.0.0.0:0              LISTENING       1111',
    '  TCP    127.0.0.1:8085         127.0.0.1:50000        ESTABLISHED     1111',
    '  TCP    127.0.0.1:50000        127.0.0.1:8085         ESTABLISHED     2222',
    '  TCP    0.0.0.0:18085          0.0.0.0:0              ABHÖREN         3333',
    '  TCP    [::]:8085              [::]:0                 ABHÖREN         4444',
    '  UDP    0.0.0.0:8085           *:*                                    5555',
  ].join('\r\n');
  assert.deepEqual(parseNetstatListeners(out, 8085), [1111, 4444]);
});

const owner = (o: Partial<PortOwner>): PortOwner => ({ pid: 77, name: 'ace-server.exe', parentPid: 5, parentName: null, ...o });

test('orphan: an ace-server whose parent is gone or is not node', () => {
  assert.equal(isOrphanedEngine(owner({})), true);
  assert.equal(isOrphanedEngine(owner({ name: '/Apps/HOT-Step/engine/ace-server', parentPid: 1, parentName: null })), true);
  assert.equal(isOrphanedEngine(owner({ parentName: 'explorer.exe' })), true);
  assert.equal(isOrphanedEngine(owner({ parentName: 'node.exe' })), false, 'a live server owns it');
  assert.equal(isOrphanedEngine(owner({ name: 'python.exe' })), false, 'not an engine');
});

function deps(owners: Array<PortOwner | null>) {
  const killed: number[] = [];
  let i = 0;
  return {
    killed,
    d: {
      findPortOwner: () => owners[Math.min(i++, owners.length - 1)],
      killPid: (pid: number) => { killed.push(pid); },
      sleepSync: () => {},
    },
  };
}

test('free port: spawn as usual', () => {
  const { d, killed } = deps([null]);
  assert.deepEqual(claimEnginePort(8085, d), { ok: true });
  assert.deepEqual(killed, []);
});

test('orphaned engine: killed, then the port is ours', () => {
  const stale = owner({});
  const { d, killed } = deps([stale, stale, null]);
  const claim = claimEnginePort(8085, d);
  assert.equal(claim.ok, true);
  assert.equal(claim.ok && claim.replaced?.pid, 77);
  assert.deepEqual(killed, [77]);
});

test('another live copy, or a stranger: refused with the PID, never killed', () => {
  for (const o of [owner({ parentName: 'node.exe', parentPid: 900 }), owner({ name: 'python.exe' })]) {
    const { d, killed } = deps([o]);
    const claim = claimEnginePort(8085, d);
    assert.equal(claim.ok, false);
    assert.match(!claim.ok ? claim.reason : '', /Port 8085 is in use .*PID 77/);
    assert.deepEqual(killed, []);
  }
});

test('an orphan that will not die: refused, not adopted', () => {
  const stale = owner({});
  const { d } = deps([stale]);
  const claim = claimEnginePort(8085, d, 0);
  assert.equal(claim.ok, false);
  assert.match(!claim.ok ? claim.reason : '', /would not exit/);
});
