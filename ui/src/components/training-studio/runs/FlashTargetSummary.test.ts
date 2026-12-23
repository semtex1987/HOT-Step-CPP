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
