import { describe, it, expect, beforeEach, vi } from 'vitest';

const askModel =
  vi.fn<(system: string, user: string, options: { maxTokens?: number }) => Promise<string>>();
vi.mock('#src/llm.js', () => ({
  askModel: (...args: Parameters<typeof askModel>) => askModel(...args),
  AnswerCutError: class AnswerCutError extends Error {},
}));
vi.mock('#src/debug.js', () => ({ log: vi.fn() }));

const { draftSearchSettings, SEARCH_BRIEF_PROMPTS, toSearchDraft } =
  await import('#src/search-brief.js');
const { AnswerCutError } = await import('#src/llm.js');

const ANSWER = {
  searchKeywords: ['Product Manager', 'PM', 'Product Owner', 'Product Lead'],
  searchMatch: 'Any',
  keywords: [' roadmap', 'stakeholders', '', 'agile'],
  stopWords: ['intern'],
  areas: [
    { label: 'Engineering ', definition: 'writes the software' },
    { label: 'product', definition: 'owns the roadmap and the backlog' },
    { label: 'other', definition: 'anything else' },
    { label: 'Product', definition: 'a duplicate under another case' },
    { label: 'marketing', definition: '' },
  ],
  relevantAreas: ['Product', 'sales'],
  workTypes: ['Remote', 'office', 'hybrid'],
  allowedLocations: ['Lisbon, Portugal'],
  excludedLocations: [],
  languages: ['english', 'Portuguese', 'Klingon'],
  minMonthlySalaryUsd: 72_000,
  siteScope: 'Web-Frontend',
};

beforeEach(() => {
  askModel.mockReset();
  askModel.mockResolvedValue(JSON.stringify(ANSWER));
});

describe('drafting settings from a description of the search', () => {
  it('asks the configured model three times at once, one prompt per group of fields', async () => {
    await draftSearchSettings('I want a remote product manager role');
    expect(askModel).toHaveBeenCalledTimes(3);
    for (const prompt of Object.values(SEARCH_BRIEF_PROMPTS)) {
      expect(askModel).toHaveBeenCalledWith(prompt, 'I want a remote product manager role', {
        maxTokens: 8000,
      });
    }
  });

  it('asks a part whose answer was cut once more with twice the room, then gives up', async () => {
    askModel.mockImplementation(async (system, _user, options) => {
      if (system !== SEARCH_BRIEF_PROMPTS.areas || options.maxTokens === 16_000) {
        return JSON.stringify(ANSWER);
      }
      throw new AnswerCutError('vendor/model ran past 8000 tokens before finishing its answer.');
    });
    expect((await draftSearchSettings('brief')).relevantAreas).toEqual(['product']);
    expect(askModel).toHaveBeenCalledWith(SEARCH_BRIEF_PROMPTS.areas, 'brief', {
      maxTokens: 16_000,
    });

    askModel.mockRejectedValue(new AnswerCutError('ran past'));
    await expect(draftSearchSettings('brief')).rejects.toThrow('ran long twice');
  });

  it('reads each part from its own answer, and fails when one part is not an object', async () => {
    askModel.mockImplementation(async (system) => {
      if (system === SEARCH_BRIEF_PROMPTS.place) return 'nothing here';
      return JSON.stringify(ANSWER);
    });
    await expect(draftSearchSettings('brief')).rejects.toThrow('did not answer with settings');
  });

  it('turns the answer into valid settings: areas as lines, labels matched, languages the detector knows', async () => {
    const draft = await draftSearchSettings('brief');
    expect(draft).toEqual({
      googleSearchKeywords: ['Product Manager', 'PM', 'Product Owner'],
      googleSearchMatch: 'any',
      keywords: ['roadmap', 'stakeholders', 'agile'],
      stopWords: ['intern'],
      areas: 'engineering: writes the software\nproduct: owns the roadmap and the backlog',
      relevantAreas: ['product'],
      workTypes: ['remote', 'hybrid'],
      allowedLocations: ['Lisbon', 'Portugal'],
      excludedLocations: [],
      allowedLanguages: ['English', 'Portuguese'],
      minMonthlySalaryUsd: 6000,
      siteScope: 'web-frontend',
    });
  });

  it('drops an area label the prompt cannot carry, and folds a definition onto one line', () => {
    const draft = toSearchDraft({
      ...ANSWER,
      areas: [
        { label: '.net', definition: 'C# servers' },
        { label: 'front-end: web', definition: 'browser UI' },
        { label: 'data (ml)', definition: 'models' },
        { label: 'frontend', definition: 'React UI\nincluding Next.js' },
      ],
      relevantAreas: ['frontend', '.net'],
    });
    expect(draft.areas).toBe('frontend: React UI including Next.js');
    expect(draft.relevantAreas).toEqual(['frontend']);
  });

  it('caps a salary past the settings ceiling instead of failing the draft', () => {
    expect(toSearchDraft({ ...ANSWER, minMonthlySalaryUsd: 150_000_000 }).minMonthlySalaryUsd).toBe(
      10_000_000,
    );
  });

  it('falls back to English when the model named no language the detectors know', () => {
    expect(toSearchDraft({ ...ANSWER, languages: [] }).allowedLanguages).toEqual(['English']);
    expect(toSearchDraft({ ...ANSWER, languages: ['Klingon'] }).allowedLanguages).toEqual([
      'English',
    ]);
  });

  it('keeps a monthly figure as it is', () => {
    expect(toSearchDraft({ ...ANSWER, minMonthlySalaryUsd: 4500 }).minMonthlySalaryUsd).toBe(4500);
  });

  it('allows a city and its country as their own entries, and a region as its countries', () => {
    const draft = toSearchDraft({
      ...ANSWER,
      allowedLocations: ['Munich, Germany', 'Remote - Canada', 'anywhere in the EU', ' '],
    });
    expect(draft.allowedLocations.slice(0, 3)).toEqual(['Munich', 'Germany', 'Canada']);
    expect(draft.allowedLocations).toContain('Poland');
    expect(draft.allowedLocations).toContain('Portugal');
    expect(draft.allowedLocations).not.toContain('United Kingdom');
    // Each once: Germany came as a country and again inside the EU.
    expect(new Set(draft.allowedLocations).size).toBe(draft.allowedLocations.length);
    expect(draft.allowedLocations.length).toBe(3 + 27 - 1);
  });

  it('drops a stop word that only repeats an unwanted area, and keeps the rest', () => {
    const draft = toSearchDraft({
      ...ANSWER,
      areas: [
        { label: 'marketing', definition: 'marketing design' },
        { label: 'research', definition: 'user research only' },
        { label: 'product', definition: 'product design' },
      ],
      relevantAreas: ['product'],
      stopWords: ['Marketing', 'UX Researcher', 'intern', 'Product Marketing', 'junior'],
    });
    expect(draft.stopWords).toEqual(['intern', 'junior']);
  });

  it('keeps only plain places as exclusions', () => {
    const draft = toSearchDraft({
      ...ANSWER,
      excludedLocations: ['United States', 'regions outside the US', 'Non-EU countries', 'Russia'],
    });
    expect(draft.excludedLocations).toEqual(['United States', 'Russia']);
  });

  it('refuses an answer that names no wanted area, since that would switch the gate off', () => {
    expect(() => toSearchDraft({ ...ANSWER, relevantAreas: ['sales'] })).toThrow(
      'named no wanted area',
    );
  });

  it('falls back to the first wanted area when no search keyword came back', () => {
    expect(toSearchDraft({ ...ANSWER, searchKeywords: [] }).googleSearchKeywords).toEqual([
      'Product',
    ]);
  });

  it('keeps "all" as the match, and reads anything else as "any"', () => {
    expect(toSearchDraft({ ...ANSWER, searchMatch: 'ALL' }).googleSearchMatch).toBe('all');
    expect(toSearchDraft({ ...ANSWER, searchMatch: 'either' }).googleSearchMatch).toBe('any');
  });

  it('defaults a misshapen field rather than failing the answer', async () => {
    askModel.mockResolvedValue(
      JSON.stringify({ ...ANSWER, stopWords: 'none', siteScope: 42, minMonthlySalaryUsd: 'n/a' }),
    );
    const draft = await draftSearchSettings('brief');
    expect(draft.stopWords).toEqual([]);
    expect(draft.siteScope).toBe('any');
    expect(draft.minMonthlySalaryUsd).toBe(0);
  });

  it('reads an answer wrapped in prose, as a model sometimes writes it', async () => {
    askModel.mockResolvedValue(`Here you go:\n${JSON.stringify(ANSWER)}\n`);
    expect((await draftSearchSettings('brief')).relevantAreas).toEqual(['product']);
  });

  it('fails on an answer that is not the settings', async () => {
    askModel.mockResolvedValue('I cannot help with that.');
    await expect(draftSearchSettings('brief')).rejects.toThrow('did not answer with settings');
    askModel.mockResolvedValue('[1, 2, 3]');
    await expect(draftSearchSettings('brief')).rejects.toThrow('did not answer with settings');
  });

  it("passes the provider's refusal through", async () => {
    askModel.mockRejectedValue(new Error('OpenRouter 401: No auth credentials found'));
    await expect(draftSearchSettings('brief')).rejects.toThrow('401');
  });

  it('shows the model the shipped areas as the worked example', () => {
    expect(SEARCH_BRIEF_PROMPTS.areas).toContain('frontend: browser UI in React');
    expect(SEARCH_BRIEF_PROMPTS.areas).not.toContain('// ');
  });

  it('asks for wanted areas first and gives them the mixed roles at the edge', () => {
    expect(SEARCH_BRIEF_PROMPTS.areas).toContain('fullstack before backend');
    expect(SEARCH_BRIEF_PROMPTS.areas).toContain(
      'The edge between a wanted area and an unwanted neighbour belongs to the wanted one',
    );
  });
});
