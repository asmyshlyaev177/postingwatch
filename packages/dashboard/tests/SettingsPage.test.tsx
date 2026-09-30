// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import React from 'react';

const VIEW = vi.hoisted(() => ({
  maxAgeDays: 7,
  workTypes: ['remote'],
  keywords: ['react', 'typescript'],
  minKeywords: 1,
  googleSearchKeywords: ['Frontend'],
  stopWords: ['Angular'],
  blacklistedCompanies: [],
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
  telegramEnabled: true,
  telegramBotToken: '',
  telegramChatId: '42',
  emailEnabled: false,
  notifyTo: '',
  notifyFrom: 'JobBot <noreply@localhost>',
  smtpHost: 'smtp.gmail.com',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  smtpPass: '',
  secretsSet: { openrouterApiKey: true, telegramBotToken: true, smtpPass: false },
}));

const OPTIONS = vi.hoisted(() => ({
  languages: ['English', 'Russian', 'Spanish'],
  locations: ['Georgia', 'Tbilisi', 'Poland'],
  companies: ['Acme Corp', 'Globex'],
}));

const saveSettings = vi.fn();
const testModel = vi.fn();
vi.mock('#src/api.js', () => ({
  fetchSettings: () => Promise.resolve(VIEW),
  fetchOptions: () => Promise.resolve(OPTIONS),
  saveSettings: (...args: unknown[]) => saveSettings(...args) as unknown,
  testModel: (...args: unknown[]) => testModel(...args) as unknown,
}));

import { SettingsPage } from '#src/pages/SettingsPage.js';

beforeEach(() => {
  testModel.mockReset();
  saveSettings.mockReset();
  // The API answers with the settings as they now stand, so the form re-seeds.
  saveSettings.mockResolvedValue(VIEW);
});

afterEach(cleanup);

const open = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
const sent = () => saveSettings.mock.calls[0][0] as Record<string, unknown>;

describe('SettingsPage', () => {
  it('fills the form from the API, lists first', async () => {
    open();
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

  it('leaves an untouched secret out of the patch, so a stored one survives', async () => {
    open();
    await screen.findByLabelText('Keywords');
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent()).not.toHaveProperty('openrouterApiKey');
    expect(sent()).not.toHaveProperty('telegramBotToken');
    expect(sent().keywords).toEqual(['react', 'typescript']);
  });

  it('sends a secret once it is typed into', async () => {
    open();
    await screen.findByLabelText('Keywords');
    fireEvent.change(screen.getByLabelText(/OpenRouter API key/), {
      target: { value: 'sk-new' },
    });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().openrouterApiKey).toBe('sk-new');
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
    const model = await screen.findByLabelText(/AI model/);
    expect((model as HTMLInputElement).value).toBe('z-ai/glm-5.3-flash');
    fireEvent.change(model, { target: { value: 'moonshotai/kimi-k3' } });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().openrouterPaidModel).toBe('moonshotai/kimi-k3');
  });

  it('tests the model in the field with a key typed but not saved, and nothing is saved', async () => {
    testModel.mockResolvedValue({ ok: true, ms: 840 });
    open();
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
    await screen.findByLabelText(/AI model/);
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

  it('saves a company picked from the ones already seen', async () => {
    open();
    const companies = await screen.findByLabelText('Blacklisted companies');
    fireEvent.focus(companies);
    fireEvent.change(companies, { target: { value: 'glob' } });
    fireEvent.click(screen.getByRole('option', { name: 'Globex' }));
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().blacklistedCompanies).toEqual(['Globex']);
  });

  it("keeps a language off the detectors' list out of the form", async () => {
    open();
    const languages = await screen.findByLabelText('Allowed languages');
    fireEvent.focus(languages);
    fireEvent.change(languages, { target: { value: 'Klingon' } });
    fireEvent.keyDown(languages, { key: 'Enter' });
    save();

    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent().allowedLanguages).toEqual(['English']);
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
    const sites = (await screen.findByLabelText(/Job sites/)) as HTMLTextAreaElement;
    expect(sites.value).toBe(VIEW.jobSites);
  });

  it('comments a site out with Ctrl+/ and saves it so, and Cmd+/ brings it back', async () => {
    open();
    const sites = (await screen.findByLabelText(/Job sites/)) as HTMLTextAreaElement;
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

  it('says so once the save lands, until the next edit', async () => {
    open();
    await screen.findByLabelText('Keywords');
    save();
    expect(await screen.findByText('Saved')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Remove react' }));
    await waitFor(() => expect(screen.queryByText('Saved')).toBeNull());
  });
});
