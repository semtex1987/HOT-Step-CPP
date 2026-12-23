import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { FlashTargetSummary } from './FlashTargetSummary';
import type { FlashTargetResult } from '../../../../../server/src/contracts/flashTraining';

Object.assign(globalThis, { React: await import('react') });

await i18n.use(initReactI18next).init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } });
const target: FlashTargetResult = { steps: 200, musicDone: false, done: false, plan: { curve: [
  { step: 50, score: 0.2, se: 0.03, guard: 0, eligible: true },
  { step: 100, score: 0.3, se: 0.02, guard: 0, eligible: true },
] } };

test('target summary shows arriving readings and the kept Plan step', () => {
  const html = renderToStaticMarkup(createElement(FlashTargetSummary, { target, running: true }));
  assert.match(html, /50: \+0\.20 ± 0\.03/);
  assert.match(html, /100: \+0\.30 ± 0\.02/);
  const kept = renderToStaticMarkup(createElement(FlashTargetSummary, { target: { ...target, plan: { ...target.plan!, step: 50 } }, running: true }));
  assert.match(kept, /kept step 50/);
  const base = renderToStaticMarkup(createElement(FlashTargetSummary, { target: { ...target, plan: { ...target.plan!, step: 0 } }, running: true }));
  assert.match(base, /kept the base plan/);
});

test('target summary says where the score test stopped Music, or why it could not', () => {
  const html = (more: Partial<FlashTargetResult>) => renderToStaticMarkup(createElement(FlashTargetSummary, { target: { ...target, steps: 2000, musicDone: true, scoreStop: true, ...more }, running: false }));
  assert.match(html({ musicStop: 800 }), /stopped at step 800: two saves in a row/);
  const together = { musicStop: 800, done: true, dit: { budget: 2000, curve: [], withLm: 800 } };
  assert.match(html(together), /stopped with Music at step 800 \(budget 2000\)/);
  assert.doesNotMatch(html({ ...together, dit: { budget: 2000, curve: [] } }), /stopped with Music/);
  const missing = html({ scoreStopBlocked: 'transcriber' });
  assert.match(missing, /trained to its budget of 2000/); assert.match(missing, /SheetSage2 is not installed/);
});
