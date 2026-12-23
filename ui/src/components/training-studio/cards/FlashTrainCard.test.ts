// FlashTrainCard.test.ts — the form opens on HOT-Approved, and the preset, the stops and the training mode agree on it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerCssStubLoader } from '../../../stores/cssStubLoader.mjs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { FLASH_PREVIEW_DEFAULTS, FLASH_RECIPE_DEFAULTS, type FlashBatchRecipe, type FlashStatusResponse, type FlashTrainRequest } from '../../../../../server/src/contracts/flashTraining';

registerCssStubLoader();
const stored = new Map<string, string>();
const localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v); }, removeItem: (k: string) => { stored.delete(k); } };
Object.assign(globalThis, { React: await import('react'), localStorage });
const { FlashTrainCard } = await import('./FlashTrainCard');
const { useTrainingStore } = await import('@/stores/trainingStore');
const { runQueries } = await import('@/queries/training-runs/queries');
const { trainingQueries } = await import('@/queries/training-data/queries');
const { window, document } = parseHTML('<html><body></body></html>');
Object.assign(window, { localStorage });
Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
await i18n.use(initReactI18next).init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } });

/** A card for a scored, prepared album; `click` presses a preset, a switch or a button by its label. */
async function open({ hasAbc = true, vramMb = 32_768, old = {}, batch = false }: { hasAbc?: boolean; vramMb?: number; old?: Record<string, unknown>; batch?: boolean } = {}) {
  stored.clear();
  stored.set('hs-flash-edits:one', JSON.stringify(old));
  const status: FlashStatusResponse = {
    trainable: true, engineBackend: 'cuda', missingModels: [], lmModels: [{ filename: 'flash-lm-bf16.gguf', name: 'Flash LM' }],
    latentEncoders: [{ id: 'e', name: 'E', installed: true }],
    prepared: { songs: 13, tokens: 50_897, hasTopK: true, hasAbc, latentEncoderId: 'e', preparedAt: 'T', stale: false },
    defaults: FLASH_RECIPE_DEFAULTS, previewDefaults: FLASH_PREVIEW_DEFAULTS, parallel: { minVramMb: 20_480, vramMb, supported: true },
    runs: [], activeRun: null, remoteActive: false, ditModelInstalled: true, previewSongs: [],
  };
  let sent: FlashTrainRequest | FlashBatchRecipe | undefined;
  useTrainingStore.setState({ trainingWorker: null, activeJobId: null, error: null, yue2BatchDraft: batch ? ['one', 'two'] : null,
    startFlashBatch: async (_ids: string[], recipe: FlashBatchRecipe) => { sent = recipe; return {} as never; } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(runQueries.gpus().queryKey, { gpus: [] } as never);
  client.setQueryData(trainingQueries.workers().queryKey, []);
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(QueryClientProvider, { client }, createElement(FlashTrainCard, { view: {
    scopeKey: 'one', datasetId: 'one', status, loading: false, error: null, busy: false, preparing: false, training: false,
    onPrepare() {}, onTrain: request => { sent = request; }, onCancel() {} } }))); });
  const buttons = () => [...host.querySelectorAll('button')];
  const toggle = (label: string) => [...host.querySelectorAll('[role="switch"]')].find(node => node.parentElement!.textContent!.includes(label));
  const button = (label: string) => buttons().find(node => node.textContent!.startsWith(label));
  return {
    toggle: (label: string) => toggle(label)?.getAttribute('aria-checked'),
    selected: () => ['HOT-Approved', 'Fast', 'Balanced', 'Thorough'].filter(name => button(name)!.className.includes('bg-blue-500/15')),
    text: () => host.textContent!,
    async click(label: string) {
      const node = toggle(label) ?? button(label);
      assert.ok(node, `Missing control: ${label}`);
      await act(async () => { (node as unknown as HTMLElement).click(); });
    },
    /** What Start sends, or undefined while it is off. */
    async start() {
      sent = undefined;
      const node = button(batch ? 'Start batch' : 'Start training')!;
      if (!node.hasAttribute('disabled')) await act(async () => { (node as unknown as HTMLElement).click(); });
      return sent as (FlashTrainRequest & FlashBatchRecipe) | undefined;
    },
    close: () => act(async () => root.unmount()),
  };
}
const HOT = { steps: 2000, saveEvery: 200, rank: 64, alpha: 64, adapterType: 'lora', stopOn: 'target', scoreStop: true, ditScoreStop: true };
const SWITCHES = ['Plan & score', 'Train DiT', 'Stop Music when it loses the score', 'Stop the DiT with Music'];

test('a new form is on HOT-Approved; each switch leaves it and a click on the preset brings it all back', async () => {
  const card = await open();
  const opened = await card.start();
  assert.deepEqual(card.selected(), ['HOT-Approved']);
  assert.deepEqual(SWITCHES.map(card.toggle), ['true', 'true', 'true', 'true']);
  for (const [key, value] of Object.entries(HOT)) assert.equal(opened!.recipe![key as keyof typeof HOT], value, key);
  assert.deepEqual([opened!.trainDit, opened!.ditMode], [true, 'together']);
  assert.match(card.text(), /none: this form is the recipe defaults/);
  for (const name of SWITCHES) {
    await card.click(name);
    assert.deepEqual(card.selected(), [], name);
    await card.click('HOT-Approved');
    assert.deepEqual(card.selected(), ['HOT-Approved'], name);
    assert.deepEqual(await card.start(), opened, name);
  }
  await card.click('Train both models together');
  await act(async () => { ([...document.querySelectorAll('button, [role="option"]')].find(n => n.textContent!.startsWith('Train both models independently')) as unknown as HTMLElement).click(); });
  assert.equal((await card.start())!.ditMode, 'independent');
  assert.deepEqual(card.selected(), [], 'independent by choice on a card with room for both');
  await card.click('HOT-Approved');
  assert.deepEqual(await card.start(), opened);
  await card.click('Balanced');
  const balanced = (await card.start())!.recipe!;
  assert.deepEqual(card.selected(), ['Balanced']);
  assert.deepEqual([balanced.steps, balanced.rank, balanced.alpha, balanced.stopOn], [1242, 32, 32, 'budget'], 'as it was before');
  await card.close();
});

test('a GPU without room for both models trains them independently, still on HOT-Approved', async () => {
  const card = await open({ vramMb: 12_288 });
  assert.deepEqual(card.selected(), ['HOT-Approved']);
  assert.equal((await card.start())!.ditMode, 'independent');
  await card.click('HOT-Approved');
  assert.equal((await card.start())!.ditMode, 'independent');
  await card.close();
});

test('without ABC scores one dataset is asked for them, and a batch leaves Plan & score to each dataset', async () => {
  const card = await open({ hasAbc: false });
  assert.deepEqual(card.selected(), ['HOT-Approved']);
  assert.match(card.text(), /Prepare ABC scores or turn off Plan & score/);
  assert.equal(await card.start(), undefined);
  await card.click('Plan & score');
  assert.deepEqual(card.selected(), []);
  assert.deepEqual((await card.start())!.recipe!.planScore, { enabled: false });
  await card.close();

  const batch = await open({ hasAbc: false, batch: true });
  assert.deepEqual(batch.selected(), ['HOT-Approved']);
  await batch.click('HOT-Approved');
  const sent = (await batch.start())!;
  assert.equal(sent.recipe!.planScore, undefined);
  assert.equal(sent.recipe!.stopOn, 'target');
  assert.deepEqual([sent.trainDit, sent.ditMode], [true, 'together']);
  await batch.close();
});

test('a form edited before HOT-Approved was the starting point keeps its recipe', async () => {
  const card = await open({ old: { rank: 16 } });
  const recipe = (await card.start())!.recipe!;
  assert.deepEqual([recipe.steps, recipe.rank, recipe.alpha, recipe.stopOn], [1242, 16, 32, 'budget']);
  await card.click('HOT-Approved');
  assert.deepEqual(card.selected(), ['HOT-Approved']);
  await card.close();
});
