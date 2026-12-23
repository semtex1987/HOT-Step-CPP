// Stubs Vite CSS and asset URL imports for Node tests.
import * as nodeModule from 'node:module';

export function registerCssStubLoader() {
  // Newer tsx versions use synchronous hooks, which run before async hooks.
  if (nodeModule.registerHooks) {
    nodeModule.registerHooks({ resolve, load });
  } else {
    nodeModule.register(import.meta.url);
  }
}

export function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('.css')) return { url: 'css-stub:' + specifier, shortCircuit: true };
  // Vite's `?url` asset imports (the pitch-shift worklet) resolve to an empty URL.
  if (specifier.endsWith('?url')) return { url: 'css-stub:' + specifier, shortCircuit: true };
  return nextResolve(specifier, context);
}

export function load(url, context, nextLoad) {
  if (url.startsWith('css-stub:')) return { format: 'module', source: url.endsWith('?url') ? "export default '';" : 'export default {};', shortCircuit: true };
  return nextLoad(url, context);
}
