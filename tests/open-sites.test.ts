import { describe, it, expect } from 'vitest';
import type { SiteConfig } from '@postingwatch/core/types';
import { loginTabs } from '../scripts/open-sites.js';

const site = (url: string): SiteConfig => ({
  key: url,
  name: new URL(url).hostname,
  url,
  enabled: true,
});

describe('loginTabs', () => {
  // Indeed runs four searches; one login covers them all, and four tabs on
  // one login page read as four logins to do.
  it('opens one tab per login board, its first search, and leaves other boards out', () => {
    const { tabs } = loginTabs([
      site('https://www.indeed.com/jobs?q=first'),
      site('https://www.indeed.com/jobs?q=second'),
      site('https://remoteok.com/remote-react-jobs'),
      site('https://www.workatastartup.com/companies?role=eng'),
    ]);
    expect(tabs.map((s) => s.url).sort()).toEqual([
      'https://www.indeed.com/jobs?q=first',
      'https://www.workatastartup.com/companies?role=eng',
    ]);
  });

  it('names the login boards the job sites no longer list', () => {
    const { missing } = loginTabs([site('https://www.indeed.com/jobs?q=first')]);
    expect(missing).toContain('www.workatastartup.com');
    expect(missing).not.toContain('www.indeed.com');
  });
});
