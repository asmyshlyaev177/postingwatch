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
  openrouterApiKey: '',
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
vi.mock('#src/api.js', () => ({
  fetchSettings: () => Promise.resolve(VIEW),
  fetchOptions: () => Promise.resolve(OPTIONS),
  saveSettings: (...args: unknown[]) => saveSettings(...args) as unknown,
}));

import { SettingsPage } from '#src/pages/SettingsPage.js';

beforeEach(() => {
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

  it('says so once the save lands, until the next edit', async () => {
    open();
    await screen.findByLabelText('Keywords');
    save();
    expect(await screen.findByText('Saved')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Remove react' }));
    await waitFor(() => expect(screen.queryByText('Saved')).toBeNull());
  });
});
