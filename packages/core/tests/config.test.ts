import { describe, it, expect, afterEach, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';

// The live file is not read, so each case sees only the variables it sets.
vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-config-${process.pid}`;
  process.env.SETTINGS_FILE = `${dir}/none.jsonc`;
});

const { config, parseBotBypassMode, rebuildConfig, repoRoot } = await import('#src/config.js');
const { getSeenTtlDays } = await import('#src/urls.js');
const { matchesBlacklistedUrl } = await import('#src/url.js');
const { DEFAULT_MERGED_PROMPT } = await import('#src/default-merged-prompt.js');
const { DEFAULT_PAID_MODEL } = await import('#src/tested-models.js');

describe('parseBotBypassMode', () => {
  it('defaults to auto when the variable is unset or blank', () => {
    expect(parseBotBypassMode(undefined)).toBe('auto');
    expect(parseBotBypassMode('')).toBe('auto');
  });

  it('accepts both modes, case- and whitespace-insensitively', () => {
    expect(parseBotBypassMode('off')).toBe('off');
    expect(parseBotBypassMode('manual')).toBe('manual');
    expect(parseBotBypassMode(' Manual ')).toBe('manual');
    expect(parseBotBypassMode('OFF')).toBe('off');
  });

  it('accepts auto, which now clicks the widget through SeleniumBase', () => {
    // The name is reused: the old `auto` drove a vision model and the real OS
    // cursor at the Turnstile checkbox, and that one is gone for good.
    expect(parseBotBypassMode('auto')).toBe('auto');
    expect(parseBotBypassMode(' AUTO ')).toBe('auto');
  });

  it('falls back to the default on a typo', () => {
    expect(parseBotBypassMode('manaul')).toBe('auto');
    expect(parseBotBypassMode('automatic')).toBe('auto');
  });
});

/** Sets or clears each variable, rebuilds config, and puts them all back after the test. */
const saved = new Map<string, string | undefined>();

function setEnv(vars: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(vars)) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rebuildConfig();
}

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
  rebuildConfig();
});

describe('the API address', () => {
  const UNSET = { API_HOST: undefined, DASHBOARD_PORT: undefined, POSTINGWATCH_API_URL: undefined };

  it('is 127.0.0.1:1356 for the API and the fetcher alike when nothing is set', () => {
    setEnv(UNSET);
    expect(config.api).toEqual({ host: '127.0.0.1', port: 1356, url: 'http://127.0.0.1:1356' });
  });

  it('sends the fetcher to loopback when the API binds every interface', () => {
    setEnv({ ...UNSET, API_HOST: '0.0.0.0', DASHBOARD_PORT: '4100' });
    expect(config.api).toEqual({ host: '0.0.0.0', port: 4100, url: 'http://127.0.0.1:4100' });
  });

  it('lets POSTINGWATCH_API_URL send the fetcher to another API', () => {
    setEnv({ ...UNSET, POSTINGWATCH_API_URL: 'http://10.0.0.2:1356' });
    expect(config.api.url).toBe('http://10.0.0.2:1356');
    expect(config.api.port).toBe(1356);
  });
});

describe('the fetch schedule', () => {
  const UNSET = { FETCH_EVERY_MINUTES: undefined, FETCH_SCHEDULE_ENABLED: undefined };

  it('is hourly and paused when nothing is set', () => {
    setEnv(UNSET);
    expect(config.fetchSchedule).toEqual({ everyMinutes: 60, enabled: false });
  });

  it('reads the interval in whole minutes, held to 15..1440', () => {
    setEnv({ FETCH_EVERY_MINUTES: '90', FETCH_SCHEDULE_ENABLED: 'true' });
    expect(config.fetchSchedule).toEqual({ everyMinutes: 90, enabled: true });
    setEnv({ FETCH_EVERY_MINUTES: '5' });
    expect(config.fetchSchedule.everyMinutes).toBe(15);
    // A timer past 2^31 ms fires at once, so a huge hand-typed value must not reach one.
    setEnv({ FETCH_EVERY_MINUTES: '100000000' });
    expect(config.fetchSchedule.everyMinutes).toBe(1440);
    setEnv({ FETCH_EVERY_MINUTES: '90.4' });
    expect(config.fetchSchedule.everyMinutes).toBe(90);
    setEnv({ FETCH_EVERY_MINUTES: 'hourly' });
    expect(config.fetchSchedule.everyMinutes).toBe(60);
  });
});

describe('paths from the environment', () => {
  // `pnpm start` runs from the repo root and `pnpm api` from packages/api: a path read from the
  // working directory would name a different folder under each.
  it('reads a relative path from the repo root, whatever the working directory', () => {
    const cwd = process.cwd();
    process.chdir(os.tmpdir());
    try {
      setEnv({
        DATA_DIR: 'scratch/data',
        CHROME_USER_DATA_DIR: 'scratch/profile',
        SEARCH_USER_DATA_DIR: 'scratch/google',
      });
      expect(config.dataDir).toBe(path.join(repoRoot, 'scratch', 'data'));
      expect(config.chromeUserDataDir).toBe(path.join(repoRoot, 'scratch', 'profile'));
      expect(config.searchUserDataDir).toBe(path.join(repoRoot, 'scratch', 'google'));
    } finally {
      process.chdir(cwd);
    }
  });

  it('keeps an absolute path as it is', () => {
    const absolute = path.join(os.tmpdir(), 'postingwatch-data');
    setEnv({ DATA_DIR: absolute });
    expect(config.dataDir).toBe(absolute);
  });
});

describe('what settings.jsonc may hold', () => {
  it('reads PORTLESS as the 1 it was always written, or the true a checkbox saves', () => {
    const cases: [string | undefined, boolean][] = [
      ['1', true],
      ['true', true],
      ['TRUE', true],
      ['0', false],
      ['false', false],
      ['', false],
      [undefined, false],
    ];
    for (const [raw, expected] of cases) {
      setEnv({ PORTLESS: raw });
      expect(config.portless, String(raw)).toBe(expected);
    }
  });

  // A form field left blank is saved blank, and a blank address dials nothing.
  it('takes a blank address or port as the default', () => {
    setEnv({
      POSTINGWATCH_API_URL: '',
      CHROME_CDP_URL: '',
      SEARCH_CDP_URL: '',
      OPENROUTER_URL: '',
      API_HOST: '',
      DASHBOARD_PORT: '',
    });
    expect(config.api).toEqual({ host: '127.0.0.1', port: 1356, url: 'http://127.0.0.1:1356' });
    expect(config.chromeCdpUrl).toBe('http://localhost:9223');
    expect(config.searchCdpUrl).toBe('http://localhost:9224');
    expect(config.openrouter.url).toBe('https://openrouter.ai/api');
  });

  it('ships 90 seen days, 7 Google profiles and auto captcha clicks', () => {
    setEnv({
      SEEN_TTL_DAYS: undefined,
      SEARCH_PROFILE_COUNT: undefined,
      BOT_BYPASS_MODE: undefined,
    });
    expect(config.seenTtlDays).toBe(90);
    expect(config.searchProfileDirs).toHaveLength(7);
    expect(config.botBypass.mode).toBe('auto');
  });

  it('keeps SEEN_TTL_DAYS as written, 0 meaning ten times the max age', () => {
    setEnv({ SEEN_TTL_DAYS: '0', MAX_AGE_DAYS: '4' });
    expect(config.seenTtlDays).toBe(0);
    expect(getSeenTtlDays()).toBe(40);
    setEnv({ SEEN_TTL_DAYS: '70' });
    expect(config.seenTtlDays).toBe(70);
    expect(getSeenTtlDays()).toBe(70);
  });

  it('ships a BLACKLISTED_URLS of social hosts, leaving linkedin.com/posts fetched', () => {
    setEnv({ BLACKLISTED_URLS: undefined });
    expect(config.blacklistedUrls).toEqual(expect.arrayContaining(['instagram.com', 'tiktok.com']));
    expect(config.blacklistedUrls).not.toContain('linkedin.com/posts');
  });

  it('blocks the short-link hosts of the shipped sites, which are their own domains', () => {
    setEnv({ BLACKLISTED_URLS: undefined });
    for (const url of [
      'https://youtu.be/e_SICQg2Wak',
      'https://fb.watch/abc123/',
      'https://redd.it/1abcde',
      'https://instagr.am/p/xyz/',
      'https://t.co/AbCdEf',
      'https://vm.tiktok.com/ZMabc/',
    ]) {
      expect(matchesBlacklistedUrl(url, config.blacklistedUrls), url).not.toBeNull();
    }
  });

  // Non-job pages Google results and harvested list pages led the fetcher to, 2026-10-18..20.
  it('blocks the non-job pages the store holds, and leaves posting pages on the same hosts', () => {
    setEnv({ BLACKLISTED_URLS: undefined });
    for (const url of [
      'https://github.com/ai-dynamo/frontend-crates/commit/36589266c840b656298918da26d062990c931e63',
      'https://o3-docs.openmrs.org/en-US/docs/migration-guides/migrate-to-core-v5/',
      'https://grafana.com/docs/grafana-cloud/observe-and-act/testing/synthetic-monitoring/',
      'https://community.openai.com/t/frontend-question/123456',
      'https://ie.indeed.com/career/full-stack-developer/salaries',
      'https://www.ambitionbox.com/reviews/wipro-salary-reviews-44',
      'https://www.ambitionbox.com/interviews/wipro-interview-questions',
      'https://www.naukri.com/urban-company-uc-overview-1221608',
      'https://www.interviewsense.org/opportunities/micron-technology-layout-engineer-full-time-boise-joh9cw/',
      'https://apps.apple.com/in/app/naukri-job-search-app/id482877505',
      'https://www.google.com/maps/place/Chen+Plumbing/@33.9331616,-84.2221573,17z',
      'https://www.linkedin.com/in/someone-1234/',
      'https://wordpress.org/plugins/frontend-dashboard/',
      'https://arena.ai/leaderboard/code/webdev',
      'https://abusix.com/wp-content/themes/abusix/careers.html',
      'https://chat.whatsapp.com/AbCdEf123',
      'https://discord.gg/abc123',
      'https://www.yankodesign.com/2026/10/20/sunseekers-mower-has-lidar-vision-and-a-serious-beef-with-leftover-grass-strips/',
      'https://theshillongtimes.com/2026/10/19/unresolved-border-dispute-remains-principal-obstacle/',
      'https://latamcent.com/blog/nearshoring-companies-for-b2b-saas-startups/',
      'https://www.anthropic.com/news/claude-sonnet-4-6',
      'https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-3-5/',
      'https://example.com/category/frontend/',
      'https://docs.typo3.org/m/typo3/reference-coreapi/main/en-us/ApiOverview/Backend/JavaScript/Modules/Modals.html',
      'https://docs.duendesoftware.com/identityserver/quickstarts/0-overview/',
      'https://help.breezy.hr/en/articles/11972522-applicant-insights',
      'https://answers.netlify.com/t/how-do-you-handle-frontend-deploys-for-a-real-time-trading-app-on-netlify/170193',
    ]) {
      expect(matchesBlacklistedUrl(url, config.blacklistedUrls), url).not.toBeNull();
    }
    for (const url of [
      'https://www.linkedin.com/jobs/view/web-developer-4480428416',
      'https://www.linkedin.com/posts/martinaux_a-startup-i-know-well-is-looking-for-a-senior-activity-7508436208658685953-GIsu',
      'https://in.indeed.com/viewjob?jk=0123456789abcdef',
      'https://www.ambitionbox.com/jobs/aem-jobs-in-cognizant-skicmp-Z8LMS',
      'https://www.naukri.com/job-listings-frontend-developer-acme-bengaluru-3-to-5-years-201025500123',
      'https://docs.google.com/document/d/1AbCdEf/edit',
      'https://docs.google.com/forms/d/e/1FAIpQLSc/viewform',
      'https://docs.acme.dev/careers/frontend-engineer',
      'https://job-boards.greenhouse.io/fanaticscollectibles/jobs/4456683009',
      'https://makevisible.notion.site/Growth-Product-Manager-3b2bcfeeca6a817a88f6cbfb55823627',
      // A startup may post a job on its blog or a dated news page.
      'https://acme.dev/blog/we-are-hiring-a-senior-frontend-engineer',
      'https://www.donegaldaily.com/2026/10/20/mccaffertys-bars-seek-experienced-graphic-designer-job/',
      'https://blog.acme.dev/careers/frontend-engineer',
      'https://example.com/category/jobs/',
      // A hiring word anywhere in host or path keeps the link, not only after the match.
      'https://jobs.lever.co/tag/8f1c2a7e-0000-4000-8000-000000000000',
      'https://acme.com/jobs/2026/10/backend-developer',
      'https://acme.com/careers/blog/senior-engineer',
      'https://acme.com/blog/join-our-team',
      'https://acme.de/blog/wir-suchen-senior-entwickler',
      'https://acme.fr/blog/nous-recrutons',
      'https://acme.nl/vacatures/2026/10/medewerker',
    ]) {
      expect(matchesBlacklistedUrl(url, config.blacklistedUrls), url).toBeNull();
    }
  });

  it('replaces the shipped BLACKLISTED_URLS with the one the settings hold', () => {
    setEnv({ BLACKLISTED_URLS: 'Example.com/Careers, jobs.example.org' });
    expect(config.blacklistedUrls).toEqual(['example.com/careers', 'jobs.example.org']);
  });

  it('asks the shipped prompt and model until the settings say otherwise', () => {
    setEnv({ MERGED_PROMPT: undefined, OPENROUTER_PAID_MODEL: undefined });
    expect(config.mergedPrompt).toBe(DEFAULT_MERGED_PROMPT);
    expect(config.openrouter.paidModel).toBe(DEFAULT_PAID_MODEL);
    setEnv({ MERGED_PROMPT: '' });
    expect(config.mergedPrompt).toBe('');
  });
});

describe('the browser container', () => {
  const UNSET = {
    BROWSER_CONTAINER: undefined,
    CHROME_USER_DATA_DIR: undefined,
    SEARCH_USER_DATA_DIR: undefined,
    SEARCH_PROFILE_COUNT: '3',
  };
  const containerRoot = () => path.join(repoRoot, 'data', 'container-profiles');

  it('is off by default and keeps the profiles on this desktop', () => {
    setEnv(UNSET);
    expect(config.browserContainer).toBe('off');
    expect(config.chromeUserDataDir).toBe(path.join(repoRoot, 'data', 'browser-profile'));
    expect(config.searchProfileDirs).toEqual(
      [1, 2, 3].map((i) => path.join(repoRoot, 'data', `google-profile-${i}`)),
    );
  });

  it('moves every profile under data/container-profiles, keeping the rotation distinct', () => {
    setEnv({ ...UNSET, BROWSER_CONTAINER: 'nvidia' });
    expect(config.browserContainer).toBe('nvidia');
    expect(config.containerProfileRoot).toBe(containerRoot());
    expect(config.chromeUserDataDir).toBe(path.join(containerRoot(), 'browser-profile'));
    expect(config.searchUserDataDir).toBe(path.join(containerRoot(), 'google-profile'));
    expect(config.searchProfileDirs).toEqual(
      [1, 2, 3].map((i) => path.join(containerRoot(), `google-profile-${i}`)),
    );
    expect(new Set(config.searchProfileDirs).size).toBe(3);
  });

  it('reads an unknown mode as off, case- and whitespace-insensitively otherwise', () => {
    setEnv({ ...UNSET, BROWSER_CONTAINER: 'apple' });
    expect(config.browserContainer).toBe('off');
    expect(config.chromeUserDataDir).toBe(path.join(repoRoot, 'data', 'browser-profile'));
    setEnv({ BROWSER_CONTAINER: ' AMD ' });
    expect(config.browserContainer).toBe('amd');
    setEnv({ BROWSER_CONTAINER: 'intel' });
    expect(config.browserContainer).toBe('intel');
  });
});
