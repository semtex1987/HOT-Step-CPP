import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { isActiveJob } from '../src/services/generation/jobTypes.js';

export const quietConsole = { log() {}, warn() {}, error() {} };

export function loadService(name, imports) {
  const file = new URL(`../src/services/${name}.ts`, import.meta.url);
  const source = fs.readFileSync(file, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file.pathname,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const module = { exports: {} };
  vm.runInNewContext(outputText, {
    module,
    exports: module.exports,
    Error,
    require(spec) {
      if (Object.hasOwn(imports, spec)) return imports[spec];
      throw new Error(`unexpected require ${spec} in ${name}`);
    },
  }, { filename: file.pathname });
  return module.exports;
}

export function loadLane() {
  const worker = { id: 'fixture-worker', ready: true };
  const engineWorkerScope = new AsyncLocalStorage();
  const workers = {
    engineWorkers: () => [worker],
    primaryWorker: () => worker,
    currentWorker: () => engineWorkerScope.getStore() ?? worker,
    runWithWorker: (selected, run) => engineWorkerScope.run(selected, run),
  };
  const lane = loadService('generation/gpuLane', {
    'node:async_hooks': { AsyncLocalStorage },
    '../../config.js': { engineWorkerScope },
    '../engineWorkers.js': workers,
  });
  return { ...lane, workers };
}

export function queueContext(lane) {
  return {
    runOnWorkerLane: lane.runOnWorkerLane,
    gpuLaneBusy: lane.gpuLaneBusy,
    gpuLaneDepth: lane.gpuLaneDepth,
    leveledConsole: quietConsole,
    isActiveJob,
    laneRuns: new Map(),
    trackBusy: (_label, run) => run,
    queueGeneratedSongMetadata() {},
  };
}
