// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import React from 'react';
import { DEFAULT_JOB_SITES } from '@postingwatch/core/default-job-sites';
import { DEFAULT_PAID_MODEL } from '@postingwatch/core/tested-models';
import { buildSiteUrl, JOB_SITE_CATALOG, sitesForScope } from '@postingwatch/core/job-site-catalog';

const DRAFT = vi.hoisted(() => ({
  googleSearchKeywords: ['Product Manager', 'PM'],
  googleSearchMatch: 'any',
  keywords: ['roadmap', 'backlog', 'stakeholders'],
  stopWords: ['intern'],
  areas: 'engineering: writes the software\nproduct: owns the roadmap',
  relevantAreas: ['product'],
  workTypes: ['remote'],
  allowedLocations: ['Lisbon, Portugal'],
  excludedLocations: [],
  allowedLanguages: ['English'],
  minMonthlySalaryUsd: 5000,
  siteScope: 'any',
}));

const saveSettings = vi.fn();
const testModel = vi.fn();
const fetchSearchDraft = vi.fn();
const fetchSettings = vi.fn();
vi.mock('#src/api.js', () => ({
  saveSettings: (...args: unknown[]) => saveSettings(...args) as unknown,
  testModel: (...args: unknown[]) => testModel(...args) as unknown,
  fetchSearchDraft: (...args: unknown[]) => fetchSearchDraft(...args) as unknown,
  fetchSettings: () => fetchSettings() as unknown,
  fetchOptions: () =>
    Promise.resolve({ languages: ['English', 'Portuguese'], locations: [], companies: [] }),
}));

import { SetupPage } from '#src/pages/SetupPage.js';

beforeEach(() => {
  saveSettings.mockReset();
  testModel.mockReset();
  fetchSearchDraft.mockReset();
  fetchSettings.mockReset();
  saveSettings.mockResolvedValue({});
  fetchSearchDraft.mockResolvedValue(DRAFT);
  // A fresh install: the shipped job sites, nothing tuned by hand.
  fetchSettings.mockResolvedValue({ jobSites: DEFAULT_JOB_SITES, maxAgeDays: 5 });
  localStorage.clear();
});

afterEach(cleanup);

function Location() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname + search}</output>;
}

const open = (path = '/setup') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/setup" element={<SetupPage />} />
          <Route path="/" element={<p>the job list</p>} />
        </Routes>
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

const button = (name: string) => screen.getByRole('button', { name });
const sent = () => saveSettings.mock.calls[0][0] as Record<string, unknown>;
const location = () => screen.getByTestId('location').textContent;

const typeKey = (value: string) =>
  fireEvent.change(screen.getByLabelText('OpenRouter API key'), { target: { value } });

describe('the model step', () => {
  it('offers the tested models with the default picked, and links where to get a key', () => {
    open();
    expect(screen.getByLabelText(/^Model/)).toHaveProperty('value', DEFAULT_PAID_MODEL);
    expect(screen.getByRole('link', { name: /Create a key/ }).getAttribute('href')).toBe(
      'https://openrouter.ai/keys',
    );
  });

  it('continues only after the typed key and model answered a test, into the URL of step 2', async () => {
    testModel.mockResolvedValueOnce({ ok: false, ms: 3, error: '401: No auth credentials found' });
    testModel.mockResolvedValueOnce({ ok: true, ms: 420 });
    open();
    expect(button('Test connection')).toHaveProperty('disabled', true);
    expect(button('Continue')).toHaveProperty('disabled', true);

    typeKey('sk-or-bad');
    fireEvent.click(button('Test connection'));
    await screen.findByText(/401: No auth credentials found/);
    expect(button('Continue')).toHaveProperty('disabled', true);

    typeKey('sk-or-good');
    fireEvent.click(button('Test connection'));
    await screen.findByText('The model answered in 0.4 s.');
    expect(testModel).toHaveBeenLastCalledWith({ model: DEFAULT_PAID_MODEL, apiKey: 'sk-or-good' });
    expect(button('Continue')).toHaveProperty('disabled', false);

    fireEvent.click(button('Continue'));
    await screen.findByRole('heading', { name: 'What you are looking for' });
    expect(sent()).toEqual({
      openrouterApiKey: 'sk-or-good',
      openrouterPaidModel: DEFAULT_PAID_MODEL,
    });
    // A reload lands on this step, not on an empty key field.
    expect(location()).toBe('/setup?step=search');
  });

  it('asks for the test again once the key or the model changes', async () => {
    testModel.mockResolvedValue({ ok: true, ms: 100 });
    open();
    typeKey('sk-or-good');
    fireEvent.click(button('Test connection'));
    await screen.findByText('The model answered in 0.1 s.');

    fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: 'other/model' } });
    expect(button('Continue')).toHaveProperty('disabled', true);
    expect(screen.queryByText(/answered in/)).toBeNull();
  });

  it('can be declined for this browser, which the list then remembers', async () => {
    open();
    fireEvent.click(button('Skip setup'));
    await screen.findByText('the job list');
    expect(localStorage.getItem('postingwatch:setup-skipped')).toBe('1');
  });
});

describe('the search step', () => {
  const brief = 'A remote product manager role, English, from Lisbon, at least 5000 USD a month.';
  const describe_ = async () => {
    fireEvent.change(screen.getByLabelText(/^Describe the job/), { target: { value: brief } });
    fireEvent.click(button('Draft the settings'));
    await screen.findByText('Save and finish');
  };

  it('drafts the fields from the description and lists the boards for its scope, the main four ticked', async () => {
    open('/setup?step=search');
    // The box opens with an example to edit, so drafting is possible at once and not from a blank.
    expect(screen.getByLabelText(/^Describe the job/)).toHaveProperty(
      'value',
      expect.stringContaining('Senior React and TypeScript developer'),
    );
    expect(button('Draft the settings')).toHaveProperty('disabled', false);
    fireEvent.change(screen.getByLabelText(/^Describe the job/), { target: { value: '' } });
    expect(button('Draft the settings')).toHaveProperty('disabled', true);
    await describe_();

    expect(fetchSearchDraft).toHaveBeenCalledWith(brief);
    // The draft is a model's guess, and the banner says so before anything is saved.
    expect(screen.getByText(/Check every value below before saving/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove roadmap' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove product' })).toBeTruthy();
    expect(screen.getByDisplayValue('5000')).toBeTruthy();
    expect(screen.getByLabelText('remote')).toHaveProperty('checked', true);
    expect(screen.getByLabelText('hybrid')).toHaveProperty('checked', false);

    const listed = sitesForScope('any');
    for (const site of listed)
      expect(screen.getByLabelText(site.host)).toHaveProperty('checked', site.ticked === true);
    expect(screen.getByLabelText('www.indeed.com')).toHaveProperty('checked', true);
    expect(screen.getByLabelText('remoteok.com')).toHaveProperty('checked', false);
    expect(listed.length).toBeLessThan(JOB_SITE_CATALOG.length);
    expect(screen.queryByLabelText('reactjobs.io')).toBeNull();
    const remoteok = listed.find((s) => s.host === 'remoteok.com')!;
    expect(screen.getByText(buildSiteUrl(remoteok, { keyword: 'Product Manager' })!)).toBeTruthy();
    expect(screen.getByText(buildSiteUrl(remoteok, { keyword: 'PM' })!)).toBeTruthy();
  });

  it('replaces the shipped job sites with the ticked boards, and saves the edited draft', async () => {
    open('/setup?step=search');
    await describe_();
    expect(screen.getByLabelText(/Set the job sites/)).toHaveProperty('checked', true);
    expect(screen.getByText(/the shipped list, which searches for React/)).toBeTruthy();
    // Beyond the four ticked by default: remoteok and Workable ticked here, Wellfound left as is.
    fireEvent.click(screen.getByLabelText('remoteok.com'));
    fireEvent.click(screen.getByLabelText('jobs.workable.com'));
    fireEvent.click(button('Save and finish'));
    await screen.findByText('the job list');

    const update = sent();
    expect(update).not.toHaveProperty('siteScope');
    expect(update.keywords).toEqual(DRAFT.keywords);
    expect(update.googleSearchKeywords).toEqual(['Product Manager', 'PM']);
    const jobSites = update.jobSites as string;
    // One listing per title per board: every title is searched for, not only the first.
    expect(jobSites).toContain(
      'https://remoteok.com/remote-product-manager-jobs\nhttps://remoteok.com/remote-pm-jobs',
    );
    expect(jobSites).toContain('q=Product%20Manager');
    expect(jobSites).toContain('q=PM&');
    // The day filters follow the stored age window: Workable takes any count, Indeed's menu
    // rounds 5 up to 7.
    expect(jobSites).toContain('&day_range=5');
    expect(jobSites).toContain('&fromage=7&');
    expect(jobSites).not.toContain('wellfound.com');
    expect(jobSites).not.toContain('reactjobs.io');
  });

  it('lists each board once for the titles together when the match is "all"', async () => {
    open('/setup?step=search');
    await describe_();
    fireEvent.change(screen.getByLabelText(/^Search match/), { target: { value: 'all' } });
    expect(screen.getByText(/once per search \(Product Manager PM\)/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('remoteok.com'));
    fireEvent.click(button('Save and finish'));
    await screen.findByText('the job list');

    const update = sent();
    expect(update.googleSearchMatch).toBe('all');
    const jobSites = update.jobSites as string;
    expect(jobSites).toContain('https://remoteok.com/remote-product-manager-pm-jobs');
    expect(jobSites).not.toContain('remote-pm-jobs');
    expect(jobSites).toContain('q=Product%20Manager%20PM&');
  });

  it('keeps job sites that were tuned by hand, unless asked to replace them', async () => {
    fetchSettings.mockResolvedValue({
      jobSites: `${DEFAULT_JOB_SITES}\nhttps://mine.example/jobs`,
    });
    open('/setup?step=search');
    await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
    await describe_();
    expect(screen.getByLabelText(/Set the job sites/)).toHaveProperty('checked', false);
    // The list is a decision already taken, so no board is shown to tick.
    expect(screen.queryByLabelText('wellfound.com')).toBeNull();
    expect(screen.getByText(/job sites stored now stay as they are/)).toBeTruthy();
    fireEvent.click(button('Save and finish'));
    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(sent()).not.toHaveProperty('jobSites');
  });

  it('refuses to save without a search keyword, or with a relevant area the areas do not name', async () => {
    open('/setup?step=search');
    await describe_();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Product Manager' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove PM' }));
    expect(screen.getByText(/A job title is needed/)).toBeTruthy();
    expect(button('Save and finish')).toHaveProperty('disabled', true);
    expect(screen.getAllByText(/Needs a job title in Latin letters/).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText(/^Search keywords/), { target: { value: 'PM' } });
    fireEvent.keyDown(screen.getByLabelText(/^Search keywords/), { key: 'Enter' });
    await waitFor(() => expect(button('Save and finish')).toHaveProperty('disabled', false));

    fireEvent.change(screen.getByLabelText(/^Areas/), {
      target: { value: 'engineering: writes the software\nproduct management: owns the roadmap' },
    });
    expect(screen.getByText(/product is not one of the areas above/)).toBeTruthy();
    expect(button('Save and finish')).toHaveProperty('disabled', true);
  });

  it('refuses to set the job sites to nothing', async () => {
    open('/setup?step=search');
    await describe_();
    for (const site of sitesForScope('any').filter((s) => s.ticked)) {
      fireEvent.click(screen.getByLabelText(site.host));
    }
    expect(screen.getByText(/Tick at least one board/)).toBeTruthy();
    expect(button('Save and finish')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByLabelText(/Set the job sites/));
    expect(button('Save and finish')).toHaveProperty('disabled', false);
  });

  it('offers a way out that keeps the settings as they are', () => {
    open('/setup?step=search');
    expect(
      screen.getByRole('link', { name: 'Keep the current settings' }).getAttribute('href'),
    ).toBe('/');
  });

  it("shows the model's failure and lets the description be sent again", async () => {
    fetchSearchDraft.mockRejectedValueOnce(new Error('OpenRouter 402: insufficient credits'));
    open('/setup?step=search');
    fireEvent.change(screen.getByLabelText(/^Describe the job/), { target: { value: brief } });
    fireEvent.click(button('Draft the settings'));
    await screen.findByText('OpenRouter 402: insufficient credits');
    expect(screen.queryByText('Save and finish')).toBeNull();

    fireEvent.click(button('Draft the settings'));
    await screen.findByText('Save and finish');
    expect(within(screen.getByRole('main')).queryByText(/402/)).toBeNull();
  });
});
