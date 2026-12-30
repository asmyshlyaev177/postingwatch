// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import React from 'react';

const VIEW = vi.hoisted(() => ({
  maxAgeDays: 7,
  workTypes: ['remote'],
  keywords: ['react', 'typescript'],
  minKeywords: 1,
  googleSearchKeywords: ['Frontend'],
  googleSearchMatch: 'any',
  stopWords: ['Angular'],
  areas: 'frontend: browser UI\nsales: closes deals',
  relevantAreas: ['frontend'],
  minRelevantShare: 50,
  blacklistedCompanies: [],
  googleExcludedCompanies: [],
  blacklistedUrls: ['instagram.com'],
  allowedLanguages: ['English'],
  allowedLocations: ['georgia'],
  excludedLocations: [],
  minMonthlySalaryUsd: 3000,
  remoteScopeMinLocations: 3,
  ghostAsDropped: false,
  mergedPrompt: 'prompt',
  humanInput: false,
  jobSites: '// Boards that need no login.\nhttps://a.example/jobs\nhttps://b.example/jobs',
  openrouterApiKey: '',
  openrouterPaidModel: 'z-ai/glm-5.3-flash',
  prescreenModel: 'typesafe/jev-1.14',
  extractModel: 'google/gemini-2.5-flash-lite',
  prescreenPrompt: '# isJob\nIs it one posting?\nYES: one posting\nNO: a list',
  telegramEnabled: true,
  telegramBotToken: '',
  telegramChatId: '42',
  emailEnabled: false,
  notifyTo: '',
  notifyFrom: 'PostingWatch <noreply@localhost>',
  smtpHost: 'smtp.gmail.com',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  smtpPass: '',
  telegramStreamEntries: false,
  scrapeWorkers: 3,
  fetchWorkers: 3,
  maxDetailFetches: 50,
  maxExtractChars: 60000,
  seenTtlDays: 0,
  atsBoardsPerRun: 0,
  atsBoardConcurrency: 6,
  atsBoardMaxMisses: 5,
  browserPath: '',
  chromeUserDataDir: '',
  chromeCdpUrl: 'http://localhost:9223',
  windowClass: '',
  browserContainer: 'off',
  searchCdpUrl: 'http://localhost:9224',
  searchLaunchPort: 9224,
  searchUserDataDir: '',
  searchProfileCount: 1,
  searchesPerProfile: 5,
  searchDiskCacheMb: 200,
  searchMonitor: '',
  searchWindowPosition: '',
  searchWindowSize: '',
  botBypassMode: 'manual',
  botManualTimeoutMs: 60000,
  botSettleTimeoutMs: 30000,
  botFocusTab: true,
  openrouterUrl: 'https://openrouter.ai/api',
  llmTimeoutMs: 120000,
  llmMaxPageChars: 20000,
  llmRetryMs: 30000,
  classifyWorkers: 5,
  relevanceMinChars: 800,
  checkLanguageRequirements: false,
  languageDetectChars: 2000,
  languageMinChars: 1000,
  locationLlmFallback: true,
  simhashThreshold: 16,
  siteHealthZeroRuns: 2,
  notifyDebounceMs: 60000,
  fetchActiveTtlMs: 900000,
  apiHost: '127.0.0.1',
  apiPort: 1356,
  fetcherApiUrl: '',
  dataDir: '',
  portless: false,
  secretsSet: { openrouterApiKey: true, telegramBotToken: true, smtpPass: false },
}));

const TELEGRAM_VIEW = vi.hoisted(() => ({
  discovery: { state: 'idle' },
  discoveredAt: null,
  channels: [
    {
      channel: 'cobalt_heron_jobs',
      title: 'Cobalt Heron Jobs',
      subscribers: 1200,
      lastPostDays: 1,
      postsPerWeek: 5,
      matchingPerWeek: 2,
      language: 'english',
    },
  ],
}));

const OPTIONS = vi.hoisted(() => ({
  languages: ['English', 'Russian', 'Spanish'],
  locations: ['Georgia', 'Tbilisi', 'Poland'],
  companies: ['Acme Corp', 'Globex'],
}));

const fetchSettings = vi.fn();
const saveSettings = vi.fn();
const testModel = vi.fn();
const fetchMonitors = vi.fn();
vi.mock('#src/api.js', () => ({
  fetchSettings: () => fetchSettings() as unknown,
  fetchOptions: () => Promise.resolve(OPTIONS),
  saveSettings: (...args: unknown[]) => saveSettings(...args) as unknown,
  testModel: (...args: unknown[]) => testModel(...args) as unknown,
  fetchMonitors: () => fetchMonitors() as unknown,
  fetchTelegramChannels: () => Promise.resolve(TELEGRAM_VIEW),
  startTelegramDiscovery: vi.fn(),
  fetchBrowserContainer: () =>
    Promise.resolve({
      mode: 'off',
      state: 'off',
      checks: [],
      agentPrompt: null,
      log: [],
      startedAt: null,
      endedAt: null,
      error: null,
    }),
}));

import { SettingsPage } from '#src/pages/SettingsPage.js';

beforeEach(() => {
  testModel.mockReset();
  fetchMonitors.mockReset();
  saveSettings.mockReset();
  fetchSettings.mockReset();
  fetchSettings.mockResolvedValue(VIEW);
  // The API answers with the settings as they now stand, so the form re-seeds.
  saveSettings.mockResolvedValue(VIEW);
});

afterEach(cleanup);

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}

const open = (path = '/settings') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <SettingsPage />
        <Search />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...rendered, client };
};

const tab = (name: string) => screen.getByRole('tab', { name });
const openTab = async (name: string) => fireEvent.click(await screen.findByRole('tab', { name }));
const search = () => screen.getByTestId('search').textContent;

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
const sent = (call = 0) => saveSettings.mock.calls[call][0] as Record<string, unknown>;

describe('SettingsPage', () => {
  it('fills the form from the API, lists first', async () => {
    open('/settings?tab=filtering');
    await screen.findByLabelText('Keywords');
    expect(screen.getByRole('button', { name: 'Remove react' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove typescript' })).toBeTruthy();
    expect(screen.getByDisplayValue('42')).toBeTruthy();
  });

  it('offers a way back to the list', async () => {
    open();
    await screen.findByLabelText('Keywords');
    expect(screen.getByRole('link', { name: 'Jobs' }).getAttribute('href')).toBe('/');
  });

  it('sends an empty patch when nothing changed, so a stored secret survives', async () => {
    open();
    await screen.findByLabelText('Keywords');
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent()).toEqual({});
  });

  it('sends only the field that was edited', async () => {
    open();
    fireEvent.change(await screen.findByLabelText(/Keywords a posting must hold/), {
      target: { value: '2' },
    });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent()).toEqual({ minKeywords: 2 });
  });

  it('measures the edit against the view the form was seeded from, not a later refetch', async () => {
    const { client } = open();
    fireEvent.change(await screen.findByLabelText(/Keywords a posting must hold/), {
      target: { value: '2' },
    });
    // Another tab saved a different field meanwhile, and this tab refetched.
    fetchSettings.mockResolvedValue({ ...VIEW, maxAgeDays: 30 });
    await act(() => client.refetchQueries({ queryKey: ['settings'] }));
    // TanStack Query tells its observers on a timeout, so the page sees the refetch one tick later.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent()).toEqual({ minKeywords: 2 });
  });

  it('measures the next edit against what the last save stored', async () => {
    saveSettings.mockImplementation((update: Record<string, unknown>) =>
      Promise.resolve({ ...VIEW, ...update, openrouterApiKey: '' }),
    );
    open();
    fireEvent.change(await screen.findByLabelText(/Keywords a posting must hold/), {
      target: { value: '2' },
    });
    await openTab('AI settings');
    fireEvent.change(screen.getByLabelText(/OpenRouter API key/), { target: { value: 'sk-new' } });
    save();
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(sent()).toEqual({ minKeywords: 2, openrouterApiKey: 'sk-new' });

    fireEvent.change(screen.getByLabelText(/AI model/), {
      target: { value: 'moonshotai/kimi-k3' },
    });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual({ openrouterPaidModel: 'moonshotai/kimi-k3' });
  });

  it('sends a secret once it is typed into', async () => {
    open();
    await openTab('AI settings');
    fireEvent.change(screen.getByLabelText(/OpenRouter API key/), {
      target: { value: 'sk-new' },
    });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().openrouterApiKey).toBe('sk-new');
  });

  it('sends how the search keywords combine', async () => {
    open();
    const match = await screen.findByLabelText(/^Search match/);
    expect((match as HTMLSelectElement).value).toBe('any');
    fireEvent.change(match, { target: { value: 'all' } });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().googleSearchMatch).toBe('all');
  });

  it('sends how many keywords a posting must hold', async () => {
    open();
    const min = await screen.findByLabelText(/Keywords a posting must hold/);
    expect((min as HTMLInputElement).value).toBe('1');
    fireEvent.change(min, { target: { value: '2' } });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().minKeywords).toBe(2);
  });

  it('sends a model typed into the AI model field, any name OpenRouter knows', async () => {
    open();
    await openTab('AI settings');
    const model = await screen.findByLabelText(/AI model/);
    expect((model as HTMLInputElement).value).toBe('z-ai/glm-5.3-flash');
    fireEvent.change(model, { target: { value: 'moonshotai/kimi-k3' } });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().openrouterPaidModel).toBe('moonshotai/kimi-k3');
  });

  it('shows the pre-screen model and questions and saves edits to both', async () => {
    open();
    await openTab('AI settings');
    const model = (await screen.findByLabelText(/Pre-screen model/)) as HTMLInputElement;
    const questions = screen.getByLabelText(/Pre-screen questions/) as HTMLTextAreaElement;
    expect(model.value).toBe('typesafe/jev-1.14');
    expect(questions.value).toBe(VIEW.prescreenPrompt);

    const edited = VIEW.prescreenPrompt.replace('NO: a list', 'NO: a list or a login page');
    fireEvent.change(model, { target: { value: '' } });
    fireEvent.change(questions, { target: { value: edited } });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().prescreenModel).toBe('');
    expect(sent().prescreenPrompt).toBe(edited);
  });

  it('shows the extraction model and saves a blank one', async () => {
    open();
    await openTab('AI settings');
    const model = (await screen.findByLabelText(/Extraction model/)) as HTMLInputElement;
    expect(model.value).toBe(VIEW.extractModel);

    fireEvent.change(model, { target: { value: '' } });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().extractModel).toBe('');
  });

  it('tests the model in the field with a key typed but not saved, and nothing is saved', async () => {
    testModel.mockResolvedValue({ ok: true, ms: 840 });
    open();
    await openTab('AI settings');
    fireEvent.change(await screen.findByLabelText(/AI model/), {
      target: { value: 'moonshotai/kimi-k3' },
    });
    fireEvent.change(screen.getByLabelText(/OpenRouter API key/), { target: { value: 'sk-new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    expect(await screen.findByText('Answered in 0.8 s.')).toBeTruthy();
    expect(testModel).toHaveBeenCalledWith({ model: 'moonshotai/kimi-k3', apiKey: 'sk-new' });
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it('leaves the key to the stored one when none is typed, and shows a refusal', async () => {
    testModel.mockResolvedValue({
      ok: false,
      ms: 120,
      error: '400: z-ai/glm-5.3-flash1 is not a valid model ID',
    });
    open();
    await openTab('AI settings');
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    expect(
      await screen.findByText('400: z-ai/glm-5.3-flash1 is not a valid model ID'),
    ).toBeTruthy();
    expect(testModel).toHaveBeenCalledWith({ model: 'z-ai/glm-5.3-flash', apiKey: undefined });
  });

  it('converts a yearly salary to the monthly floor that is stored', async () => {
    open();
    await screen.findByLabelText('Keywords');
    fireEvent.change(screen.getByDisplayValue('/ month'), { target: { value: 'yearly' } });
    expect(screen.getByDisplayValue('36000')).toBeTruthy();

    fireEvent.change(screen.getByDisplayValue('36000'), { target: { value: '60000' } });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().minMonthlySalaryUsd).toBe(5000);
  });

  it('offers the area labels as the relevant areas, and flags one the areas no longer name', async () => {
    open('/settings?tab=filtering');
    const relevant = await screen.findByLabelText('Relevant areas');
    fireEvent.focus(relevant);
    fireEvent.change(relevant, { target: { value: 'sal' } });
    fireEvent.click(screen.getByRole('option', { name: 'sales' }));
    const areas = screen.getByRole('textbox', { name: /^Areas/ });
    fireEvent.change(areas, { target: { value: 'ui: browser UI\nsales: closes deals' } });
    expect(screen.getByText(/frontend is not one of the areas above/)).toBeTruthy();
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().relevantAreas).toEqual(['frontend', 'sales']);
    expect(sent().areas).toBe('ui: browser UI\nsales: closes deals');
  });

  it('saves a company picked from the ones already seen', async () => {
    open('/settings?tab=filtering');
    const companies = await screen.findByLabelText('Blacklisted companies');
    fireEvent.focus(companies);
    fireEvent.change(companies, { target: { value: 'glob' } });
    fireEvent.click(screen.getByRole('option', { name: 'Globex' }));
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().blacklistedCompanies).toEqual(['Globex']);
  });

  it('saves a typed Google search exclusion', async () => {
    open('/settings?tab=filtering');
    const excluded = await screen.findByLabelText('Excluded from Google searches');
    fireEvent.focus(excluded);
    fireEvent.change(excluded, { target: { value: 'Initech' } });
    fireEvent.keyDown(excluded, { key: 'Enter' });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().googleExcludedCompanies).toEqual(['Initech']);
  });

  it('saves a typed blacklisted URL beside the ones already listed', async () => {
    open();
    const urls = await screen.findByLabelText('Blacklisted URLs');
    fireEvent.focus(urls);
    fireEvent.change(urls, { target: { value: 'linkedin.com/posts' } });
    fireEvent.keyDown(urls, { key: 'Enter' });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().blacklistedUrls).toEqual(['instagram.com', 'linkedin.com/posts']);
  });

  it("keeps a language off the detectors' list out of the form", async () => {
    open();
    const languages = await screen.findByLabelText('Allowed languages');
    fireEvent.focus(languages);
    fireEvent.change(languages, { target: { value: 'Klingon' } });
    fireEvent.keyDown(languages, { key: 'Enter' });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent()).not.toHaveProperty('allowedLanguages');
  });

  it('saves the ghost switch', async () => {
    open();
    fireEvent.click(await screen.findByLabelText('Show likely ghost jobs as dropped'));
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().ghostAsDropped).toBe(true);
  });

  it('shows the job sites with their comments', async () => {
    open();
    await openTab('Job sites');
    const sites = (await screen.findByRole('textbox', {
      name: /Job sites/,
    })) as HTMLTextAreaElement;
    expect(sites.value).toBe(VIEW.jobSites);
  });

  it('comments a site out with Ctrl+/ and saves it so, and Cmd+/ brings it back', async () => {
    open();
    await openTab('Job sites');
    const sites = (await screen.findByRole('textbox', {
      name: /Job sites/,
    })) as HTMLTextAreaElement;
    const at = sites.value.indexOf('https://b');
    sites.setSelectionRange(at, at);
    fireEvent.keyDown(sites, { key: '/', code: 'Slash', ctrlKey: true });

    const commented = VIEW.jobSites.replace('https://b', '// https://b');
    expect(sites.value).toBe(commented);
    expect(sites.selectionStart).toBe(at + 3);
    save();
    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().jobSites).toBe(commented);

    fireEvent.keyDown(sites, { key: '/', code: 'Slash', metaKey: true });
    expect(sites.value).toBe(VIEW.jobSites);
  });

  it('switches a discovered Telegram channel as a job-sites line, kept by Save', async () => {
    open();
    await openTab('Job sites');
    const sites = (await screen.findByRole('textbox', {
      name: /Job sites/,
    })) as HTMLTextAreaElement;
    const watch = (await screen.findByRole('switch', {
      name: 'Watch cobalt_heron_jobs',
    })) as HTMLInputElement;
    expect(watch.checked).toBe(false);

    fireEvent.click(watch);
    const added = `${VIEW.jobSites}\nhttps://t.me/s/cobalt_heron_jobs`;
    expect(sites.value).toBe(added);
    expect(watch.checked).toBe(true);
    // Nothing is written until Save, like any other field.
    expect(saveSettings).not.toHaveBeenCalled();
    save();
    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().jobSites).toBe(added);

    fireEvent.click(watch);
    expect(sites.value).toBe(`${VIEW.jobSites}\n// https://t.me/s/cobalt_heron_jobs`);
  });

  it('says so once the save lands, until the next edit', async () => {
    open('/settings?tab=filtering');
    await screen.findByLabelText('Keywords');
    save();
    expect(await screen.findByText('Saved')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Remove react' }));
    await waitFor(() => expect(screen.queryByText('Saved')).toBeNull());
  });

  describe('tabs', () => {
    it('opens on Main, with the other tabs hidden until picked', async () => {
      open();
      await screen.findByLabelText('Keywords');
      expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
        'Main',
        'Filtering',
        'AI settings',
        'Notifications',
        'Job sites',
        'Advanced',
      ]);
      expect(tab('Main').getAttribute('aria-selected')).toBe('true');
      expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();

      fireEvent.click(tab('AI settings'));
      expect(tab('AI settings').getAttribute('aria-selected')).toBe('true');
      expect(screen.getByRole('button', { name: 'Test connection' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Remove react' })).toBeNull();
      expect(search()).toBe('?tab=ai');

      fireEvent.click(tab('Filtering'));
      expect(search()).toBe('?tab=filtering');
      fireEvent.click(tab('Main'));
      expect(search()).toBe('');
    });

    it('starts a newly picked tab at its top, not at the offset the last one was scrolled to', async () => {
      const { container } = open();
      await screen.findByLabelText('Keywords');
      const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')!;
      scroller.scrollTop = 900;
      fireEvent.click(tab('AI settings'));
      // happy-dom lays nothing out, so the header is 0 px tall and the top is 0.
      expect(scroller.scrollTop).toBe(0);
    });

    it('holds the limits, the allowed languages and locations, and where the browsers run on Main', async () => {
      open();
      await screen.findByLabelText('Keywords');
      const panelOf = (el: HTMLElement) =>
        el.closest<HTMLElement>('[role="tabpanel"]')?.dataset.tab;
      const onMain = [
        screen.getByLabelText(/^Max age \(days\)/),
        screen.getAllByLabelText(/^Min salary \(USD\)/)[0]!,
        screen.getByText('Work types'),
        screen.getByLabelText(/^Remote scope: min locations/),
        screen.getByLabelText('Allowed languages'),
        screen.getByLabelText('Allowed locations'),
        screen.getByLabelText(/Where the browsers run/),
      ];
      expect(onMain.map(panelOf)).toEqual(Array(onMain.length).fill('main'));
      const onFiltering = [
        screen.getByLabelText('Excluded locations'),
        screen.getByRole('checkbox', { name: 'Show likely ghost jobs as dropped', hidden: true }),
      ];
      expect(onFiltering.map(panelOf)).toEqual(['filtering', 'filtering']);
    });

    it('opens the tab its URL names, and Main for a name it does not know', async () => {
      open('/settings?tab=notifications');
      await screen.findByLabelText('Keywords');
      expect(tab('Notifications').getAttribute('aria-selected')).toBe('true');
      expect(screen.getByRole('checkbox', { name: 'Send jobs to Telegram' })).toBeTruthy();

      cleanup();
      open('/settings?tab=nope');
      await screen.findByLabelText('Keywords');
      expect(tab('Main').getAttribute('aria-selected')).toBe('true');
    });

    it('moves between tabs with the arrow keys, wrapping at the ends, and Home and End', async () => {
      open();
      await screen.findByLabelText('Keywords');
      fireEvent.keyDown(tab('Main'), { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(tab('Advanced'));
      expect(tab('Advanced').getAttribute('aria-selected')).toBe('true');

      fireEvent.keyDown(tab('Advanced'), { key: 'ArrowRight' });
      expect(document.activeElement).toBe(tab('Main'));
      fireEvent.keyDown(tab('Main'), { key: 'End' });
      expect(document.activeElement).toBe(tab('Advanced'));
      fireEvent.keyDown(tab('Advanced'), { key: 'Home' });
      expect(document.activeElement).toBe(tab('Main'));
      // One stop in the Tab order: the arrows move within the list.
      expect(tab('Main').tabIndex).toBe(0);
      expect(tab('Filtering').tabIndex).toBe(-1);
    });

    it('keeps edits made on every tab and sends them in one save', async () => {
      open('/settings?tab=filtering');
      await screen.findByLabelText('Keywords');
      fireEvent.click(screen.getByRole('button', { name: 'Remove react' }));
      fireEvent.click(tab('AI settings'));
      fireEvent.change(screen.getByLabelText(/AI model/), {
        target: { value: 'moonshotai/kimi-k3' },
      });
      fireEvent.click(tab('Notifications'));
      fireEvent.change(screen.getByLabelText('Chat id'), { target: { value: '7' } });
      fireEvent.click(tab('Filtering'));
      save();

      await waitFor(() => expect(saveSettings).toHaveBeenCalled());
      expect(sent().keywords).toEqual(['typescript']);
      expect(sent().openrouterPaidModel).toBe('moonshotai/kimi-k3');
      expect(sent().telegramChatId).toBe('7');
    });

    // The browser cannot focus an invalid field inside a hidden panel, so it would refuse
    // the save with nothing on screen to say why.
    it('brings up the tab holding a field the browser finds invalid', async () => {
      open();
      await openTab('Notifications');
      const port = screen.getByLabelText('Port') as HTMLInputElement;
      fireEvent.change(port, { target: { value: '70000' } });
      fireEvent.click(tab('Filtering'));

      fireEvent.invalid(port);
      expect(tab('Notifications').getAttribute('aria-selected')).toBe('true');
      expect(port.closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(false);
    });
  });

  describe('the keys that used to live in .env', () => {
    it('edits one under Advanced and sends it typed, as the API stores it', async () => {
      open();
      await openTab('Advanced');
      const workers = screen.getByLabelText(/Sites in parallel/) as HTMLInputElement;
      expect(workers.value).toBe('3');
      fireEvent.change(workers, { target: { value: '5' } });
      fireEvent.change(screen.getByLabelText(/On a captcha/), { target: { value: 'off' } });
      fireEvent.change(screen.getByLabelText(/Attach to a browser at/), {
        target: { value: 'http://127.0.0.1:9333' },
      });
      fireEvent.click(screen.getByLabelText(/Front the challenged tab/));
      save();

      await waitFor(() => expect(saveSettings).toHaveBeenCalled());
      expect(sent()).toEqual({
        scrapeWorkers: 5,
        botBypassMode: 'off',
        chromeCdpUrl: 'http://127.0.0.1:9333',
        botFocusTab: false,
      });
    });

    it('offers the browsers on this desktop or in a container, on each GPU or none', async () => {
      open();
      await screen.findByLabelText('Keywords');
      const select = screen.getByLabelText(/Where the browsers run/) as HTMLSelectElement;
      expect([...select.options].map((o) => [o.value, o.text])).toEqual([
        ['off', 'Brave on this desktop'],
        ['nvidia', 'In a container, NVIDIA GPU'],
        ['amd', 'In a container, AMD GPU'],
        ['intel', 'In a container, Intel GPU'],
        ['software', 'In a container, no GPU'],
      ]);
      fireEvent.change(select, { target: { value: 'amd' } });
      // The status below reads the saved mode, so an unsaved pick only asks for a save.
      expect(
        screen.getByText('Save to check this machine and build the browser image.'),
      ).toBeTruthy();
      save();

      await waitFor(() => expect(saveSettings).toHaveBeenCalled());
      expect(sent()).toEqual({ browserContainer: 'amd' });
    });

    it('lists the monitors xrandr names on request, and a click fills the field', async () => {
      fetchMonitors.mockResolvedValue({
        monitors: [
          { index: 0, name: 'eDP-1', width: 1920, height: 1080, x: 0, y: 0 },
          { index: 2, name: 'HDMI-A-1', width: 1920, height: 1080, x: 3840, y: 0 },
        ],
        note: null,
      });
      open();
      await openTab('Advanced');
      fireEvent.click(screen.getByRole('button', { name: 'Identify monitors' }));
      fireEvent.click(await screen.findByRole('button', { name: /HDMI-A-1/ }));

      expect((screen.getByLabelText(/^Monitor/) as HTMLInputElement).value).toBe('HDMI-A-1');
      save();
      await waitFor(() => expect(saveSettings).toHaveBeenCalled());
      expect(sent().searchMonitor).toBe('HDMI-A-1');
    });

    it('says why there is no monitor to pick', async () => {
      fetchMonitors.mockResolvedValue({
        monitors: [],
        note: 'No X server (DISPLAY is unset), so the window cannot be pinned.',
      });
      open();
      await openTab('Advanced');
      fireEvent.click(screen.getByRole('button', { name: 'Identify monitors' }));

      expect(await screen.findByText(/No X server/)).toBeTruthy();
      expect(saveSettings).not.toHaveBeenCalled();
    });

    it('keeps the Telegram stream switch beside the bot', async () => {
      open();
      await openTab('Notifications');
      fireEvent.click(screen.getByLabelText(/Send each job as it passes/));
      save();

      await waitFor(() => expect(saveSettings).toHaveBeenCalled());
      expect(sent().telegramStreamEntries).toBe(true);
    });
  });
});
