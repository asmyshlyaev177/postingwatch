/**
 * The setup wizard end to end: a real API, the dashboard from source in a real browser, and
 * the stand-in model answering the wizard's calls, or refusing, or never answering. `pnpm test:e2e`.
 */

import fs from 'node:fs';
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import type { Health, SettingsView } from '@postingwatch/api/contract';
import { DEFAULT_JOB_SITES } from '@postingwatch/core/default-job-sites';
import {
  openPage,
  startApi,
  startDashboard,
  startFakeModel,
  startSuiteBrowser,
  waitFor,
} from './harness.js';
import type { Api, FakeModel, Page, SuiteBrowser } from './harness.js';

/** What the stand-in answers every call with: a product search, so no shipped frontend value can pass for it. */
const DRAFT = {
  searchKeywords: ['Product Manager', 'Product Owner'],
  searchMatch: 'any',
  keywords: ['roadmap', 'backlog', 'stakeholders', 'discovery'],
  stopWords: ['intern', 'engineer'],
  areas: [
    { label: 'engineering', definition: 'writes the software' },
    { label: 'product', definition: 'owns the roadmap and the backlog' },
  ],
  relevantAreas: ['product'],
  workTypes: ['remote', 'hybrid'],
  allowedLocations: ['Lisbon, Portugal'],
  excludedLocations: [],
  languages: ['English', 'Portuguese'],
  minMonthlySalaryUsd: 5000,
  siteScope: 'any',
};

const KEY = 'sk-e2e-onboarding';
const MODEL = 'stand-in/model';
const BRIEF = 'A remote product manager role, English and Portuguese, from Lisbon.';

let browser: SuiteBrowser;
let model: FakeModel;
/** What the stand-in answers; a test swaps it for something that is not settings. */
let answer: Record<string, unknown> = DRAFT;
let api: Api;
let page: Page;
/** Undone in reverse after each test, so nothing a test started outlives it. */
const undo: Array<() => unknown> = [];

beforeAll(async () => {
  [browser, model] = await Promise.all([startSuiteBrowser(), startFakeModel(() => answer)]);
});

afterAll(async () => {
  await Promise.all([model?.close(), browser?.stop()]);
});

afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
  answer = DRAFT;
  model.setDown(false);
  model.setUnknown(false);
  model.calls.length = 0;
});

/** The merged prompt and the shipped job sites set: a fresh install, with or without a key.
 *  No fetch runs here, so the real boards in that list are never walked. */
async function startInstall(extraEnv: Record<string, string> = {}): Promise<void> {
  api = await startApi(browser, {
    JOB_SITES: DEFAULT_JOB_SITES,
    OPENROUTER_URL: model.url,
    OPENROUTER_PAID_MODEL: '',
    MERGED_PROMPT: 'Answer with the facts as one JSON object.',
    LLM_TIMEOUT_MS: '1500',
    ...extraEnv,
  });
  undo.push(() => api.stop());
  const dashboard = await startDashboard(api.url);
  undo.push(() => dashboard.close());
  page = await openPage(
    browser.profileDir,
    `${dashboard.url}${extraEnv.OPENROUTER_API_KEY ? '/setup?step=search' : ''}`,
  );
  undo.push(() => page.close());
}

const button = (label: string) =>
  `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const clickButton = (label: string) => page.evaluate(`${button(label)}.click()`);
const buttonEnabled = (label: string) =>
  page.evaluate<boolean>(`Boolean(${button(label)}) && !${button(label)}.disabled`);
const buttonShown = (label: string) => page.evaluate<boolean>(`Boolean(${button(label)})`);
const hasText = (pattern: RegExp) =>
  page.evaluate<boolean>(`${pattern}.test(document.body.textContent)`);
const location = () => page.evaluate<string>('location.pathname + location.search');
const until = (check: () => Promise<boolean>, ms = 20_000) => waitFor(check, Boolean, ms);
const at = (path: string, ms = 20_000) => waitFor(location, (now) => now === path, ms);

/** React owns the input's value, so it is set through the prototype's setter and told. */
const fill = (selector: string, value: string) =>
  page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);

const settings = () => api.json<SettingsView>('/api/settings');
const needsSetup = async () => (await api.json<Health>('/api/health')).needsSetup;

async function fillModelStep(): Promise<void> {
  await at('/setup', 30_000);
  await until(() => hasText(/The model that reads every posting/), 10_000);
  await fill('input[type="password"]', KEY);
  await fill('input[list]', MODEL);
  await until(() => buttonEnabled('Test connection'), 5_000);
}

async function draft(): Promise<void> {
  // Often the first render on a fresh Vite cache, as in fillModelStep: 10 s ran out on the
  // Windows VM (2026-10-11).
  await until(() => hasText(/What you are looking for/), 30_000);
  await fill('textarea', BRIEF);
  await clickButton('Draft the settings');
}

describe('the first run', () => {
  it('opens the wizard, takes the key and model once tested, drafts the search, and lands on the list', async () => {
    await startInstall();
    expect(await needsSetup()).toBe(true);

    await fillModelStep();
    await clickButton('Test connection');
    await until(() => hasText(/The model answered in \d+\.\d s\./));
    expect(model.calls).toHaveLength(1);
    await until(() => buttonEnabled('Continue'), 5_000);
    await clickButton('Continue');

    await at('/setup?step=search');
    const afterKey = await settings();
    expect(afterKey.secretsSet.openrouterApiKey).toBe(true);
    expect(afterKey.openrouterPaidModel).toBe(MODEL);
    expect(await needsSetup()).toBe(false);
    // The file is what the next start reads, so the key has to be there, not only in memory.
    expect(fs.readFileSync(api.env.SETTINGS_FILE, 'utf8')).toContain(KEY);

    // A reload lands on the step in progress, not on an empty key field.
    await page.evaluate('location.reload()');
    await until(() => hasText(/What you are looking for/));
    expect(await location()).toBe('/setup?step=search');

    await draft();
    await until(() => buttonEnabled('Save and finish'), 30_000);
    // The test call, then the draft's three asks at once.
    expect(model.calls).toHaveLength(4);
    expect(
      await page.evaluate<boolean>(
        `Boolean(document.querySelector('[aria-label="Remove roadmap"]'))`,
      ),
    ).toBe(true);
    expect(await hasText(/the shipped list, which searches for React/)).toBe(true);
    // The main four are ticked; remoteok is ticked here for the per-title listing below.
    await page.evaluate(
      `[...document.querySelectorAll('input[type=checkbox]')].find((c) => c.closest('label').textContent.trim() === 'remoteok.com').click()`,
    );

    await clickButton('Save and finish');
    await at('/');
    await until(() => buttonEnabled('Run'), 30_000);

    const saved = await settings();
    expect(saved.googleSearchKeywords).toEqual(DRAFT.searchKeywords);
    expect(saved.googleSearchMatch).toBe('any');
    expect(saved.keywords).toEqual(DRAFT.keywords);
    // "engineer" only repeats the unwanted engineering area, so the clean-up drops it.
    expect(saved.stopWords).toEqual(['intern']);
    expect(saved.areas).toBe(
      'engineering: writes the software\nproduct: owns the roadmap and the backlog',
    );
    expect(saved.relevantAreas).toEqual(['product']);
    expect(saved.workTypes).toEqual(['remote', 'hybrid']);
    expect(saved.allowedLanguages).toEqual(['English', 'Portuguese']);
    expect(saved.minMonthlySalaryUsd).toBe(5000);
    // The boards for a general search, one listing per title, in place of the React list.
    expect(saved.jobSites).toContain(
      'https://remoteok.com/remote-product-manager-jobs\nhttps://remoteok.com/remote-product-owner-jobs',
    );
    expect(saved.jobSites).toContain('https://ats.local/boards');
    expect(saved.jobSites).toContain('&fromage=3&');
    // Unticked by default, so not saved.
    expect(saved.jobSites).not.toContain('wellfound.com');
    // Best yield first, as the wizard listed them.
    expect(saved.jobSites.indexOf('linkedin.com')).toBeLessThan(
      saved.jobSites.indexOf('remoteok.com'),
    );
    expect(saved.jobSites).not.toContain('reactjobs.io');
    expect(saved.jobSites).not.toContain('react');
  }, 180_000);

  it('can be declined, and the list remembers that across a reload', async () => {
    await startInstall();
    // The flag is per origin, and a later dashboard may get this port back.
    undo.push(() => page.evaluate('localStorage.clear()'));
    await fillModelStep();
    await clickButton('Skip setup');
    await at('/');
    await until(() => buttonEnabled('Run'), 30_000);

    await page.evaluate('location.reload()');
    await until(() => buttonEnabled('Run'), 30_000);
    expect(await location()).toBe('/');
    expect(await hasText(/The model that reads every posting/)).toBe(false);
    // Nothing was saved: the API still has no key, and still asks.
    expect(await needsSetup()).toBe(true);
    expect((await settings()).secretsSet.openrouterApiKey).toBe(false);
  }, 120_000);
});

describe('what the provider refuses', () => {
  it("shows the provider's refusal of the model, keeps Continue shut, and opens it once a test passes", async () => {
    await startInstall();
    await fillModelStep();

    model.setUnknown(true);
    await clickButton('Test connection');
    await until(() => hasText(/400: .*not a valid model ID/));
    expect(await hasText(/Check the key and the model, then test again/)).toBe(true);
    expect(await buttonEnabled('Continue')).toBe(false);
    expect((await settings()).secretsSet.openrouterApiKey).toBe(false);

    model.setUnknown(false);
    await until(() => buttonEnabled('Test connection'), 5_000);
    await clickButton('Test connection');
    await until(() => hasText(/The model answered in/));
    expect(await buttonEnabled('Continue')).toBe(true);
    expect(model.calls).toHaveLength(2);
  }, 120_000);

  it('shows a model that never answers the draft, and takes the description again once it does', async () => {
    await startInstall({ OPENROUTER_API_KEY: KEY, OPENROUTER_PAID_MODEL: MODEL });
    model.setDown(true);
    await draft();
    // The message rounds 1.5 s up; the figure is the worker's, not this test's to pin.
    await until(() => hasText(/timed out after \d+s .* no response/));
    expect(await buttonShown('Save and finish')).toBe(false);

    model.setDown(false);
    await until(() => buttonEnabled('Draft the settings'), 5_000);
    await clickButton('Draft the settings');
    await until(() => buttonEnabled('Save and finish'), 30_000);
    expect(await hasText(/timed out/)).toBe(false);
  }, 120_000);

  // The stand-in always answers JSON, so an unusable answer here is one with every field
  // missing: it parses to defaults, and the draft fails on the one thing it cannot default.
  it('shows an answer that is not settings as such, and saves nothing on the way out', async () => {
    await startInstall({ OPENROUTER_API_KEY: KEY, OPENROUTER_PAID_MODEL: MODEL });
    const before = await settings();
    answer = { hello: 'world' };
    await draft();
    await until(() => hasText(/The model named no wanted area/));
    expect(await buttonShown('Save and finish')).toBe(false);

    await page.evaluate(
      `[...document.querySelectorAll('a')].find((a) => a.textContent.trim() === 'Keep the current settings').click()`,
    );
    await at('/');
    const after = await settings();
    expect(after.keywords).toEqual(before.keywords);
    expect(after.jobSites).toBe(before.jobSites);
  }, 120_000);
});
