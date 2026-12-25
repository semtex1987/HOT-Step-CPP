import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { FlashLadderPreview } from '../../../../../server/src/contracts/flashTraining';
import { registerCssStubLoader } from '../../../stores/cssStubLoader.mjs';
import { MemoryStorage } from '@/services/preferencesTestFake';

registerCssStubLoader();
const { window, document } = parseHTML('<html><body><main></main></body></html>');
Object.assign(globalThis, { localStorage: new MemoryStorage(), React: await import('react') });
const { FlashPreviewScoreButton } = await import('./FlashPreviewScore');
Object.assign(globalThis, { window, document, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(window.HTMLElement.prototype, { pause() {}, load() {} });
await i18n.use(initReactI18next).init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } });

test('only the selected Flash take loads its score, and a blind modal uses a neutral title', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.querySelector('main')!);
  const preview: FlashLadderPreview = {
    id: 'extra take', step: 250, base: false, file: 'step000250-s88.wav', audioUrl: '/audio/step000250-s88.wav',
    seconds: 5, seed: 88, caption: '', ms: 1000, ts: 1, extra: true, endedOnItsOwn: true, hasScore: true,
  };
  const urls: string[] = [];
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = (async url => {
    urls.push(String(url));
    return new Response(JSON.stringify({ abc: 'X:1\nT:Step 250\nK:C\nC D E F|' }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, [
      createElement(FlashPreviewScoreButton, { key: 'old', datasetId: 'd', run: 'run-250', blind: true, preview: { ...preview, hasScore: false } }),
      createElement(FlashPreviewScoreButton, { key: 'extra', datasetId: 'd', run: 'run-250', blind: true, preview }),
    ])));
    const [old, extra] = document.querySelectorAll('main button');
    assert.equal(old.hasAttribute('disabled'), true);
    assert.match(document.querySelector('main')!.textContent!, /No score saved/);
    assert.deepEqual(urls, []);
    await act(async () => { (extra as unknown as HTMLElement).click(); });
    assert.deepEqual(urls, ['/api/training/datasets/d/flash-previews/score?run=run-250&take=extra+take']);
    const modal = document.querySelector('[role="dialog"]')!;
    assert.equal(modal.getAttribute('aria-label'), 'Preview score');
    assert.equal(modal.querySelector('audio')?.getAttribute('src'), preview.audioUrl);
    assert.doesNotMatch(modal.textContent!, /250|\.wav|\/api\/|Show ABC text/);
    await act(async () => { (modal.querySelector('[aria-label="Close"]') as unknown as HTMLElement).click(); });
    assert.equal(document.querySelector('[role="dialog"]'), null);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    globalThis.fetch = fetchBefore;
  }
});
