import { describe, it, expect } from 'vitest';
import {
  jobIdKey,
  canonicalUrl,
  fileLinkExtension,
  linkedInPostingOf,
  matchesBlacklistedUrl,
  siteKey,
} from '#src/url.js';

describe('jobIdKey', () => {
  it('extracts the jk query param from Indeed viewjob URLs', () => {
    expect(jobIdKey('https://www.indeed.com/viewjob?jk=abc123def456')).toBe(
      'www.indeed.com:abc123def456',
    );
  });

  it('normalises jk param to lowercase', () => {
    expect(jobIdKey('https://www.indeed.com/viewjob?jk=ABC123DEF456')).toBe(
      'www.indeed.com:abc123def456',
    );
  });

  it('ignores jk params shorter than 8 chars and falls through to numeric detection', () => {
    // path has 7925966 → numeric match
    const result = jobIdKey('https://example.com/jobs/7925966?jk=short');
    expect(result).toBe('example.com:7925966');
  });

  it('extracts a levels.fyi jobId, numeric or base36', () => {
    expect(jobIdKey('https://www.levels.fyi/jobs?jobId=104167246237967046')).toBe(
      'www.levels.fyi:104167246237967046',
    );
    expect(jobIdKey('https://www.levels.fyi/jobs?jobId=0onkt9m5fluck')).toBe(
      'www.levels.fyi:0onkt9m5fluck',
    );
  });

  it('extracts a hyphenated UUID from the path', () => {
    const result = jobIdKey('https://example.com/jobs/550e8400-e29b-41d4-a716-446655440000');
    expect(result).toBe('example.com:550e8400e29b41d4a716446655440000');
  });

  it('extracts a compact 32-char hex UUID from the path', () => {
    const result = jobIdKey('https://example.com/550e8400e29b41d4a716446655440000');
    expect(result).toBe('example.com:550e8400e29b41d4a716446655440000');
  });

  it('extracts the longest numeric run of 4+ digits (Greenhouse, Lever)', () => {
    expect(jobIdKey('https://boards.greenhouse.io/acme/jobs/7925966')).toBe(
      'boards.greenhouse.io:7925966',
    );
  });

  it('picks the longer of multiple numeric segments', () => {
    // "/v2/jobs/123456789" — 2 is too short to match (< 4 digits), 123456789 is the winner
    const result = jobIdKey('https://example.com/v2/jobs/123456789');
    expect(result).toBe('example.com:123456789');
  });

  it('extracts an alphanumeric slug that contains at least one digit', () => {
    expect(jobIdKey('https://arc.dev/remote-jobs/omdz9xhz1u')).toBe('arc.dev:omdz9xhz1u');
  });

  it('returns null when the path has no recognisable job ID', () => {
    expect(jobIdKey('https://example.com/jobs')).toBeNull();
    expect(jobIdKey('https://example.com/')).toBeNull();
    expect(jobIdKey('https://example.com/jobs/senior-react-developer')).toBeNull();
  });

  it('returns null for malformed URLs', () => {
    expect(jobIdKey('not-a-url')).toBeNull();
    expect(jobIdKey('')).toBeNull();
  });

  it('scopes keys by hostname so identical IDs on different sites stay distinct', () => {
    const keyA = jobIdKey('https://siteA.com/jobs/12345678');
    const keyB = jobIdKey('https://siteB.com/jobs/12345678');
    expect(keyA).not.toBe(keyB);
    expect(keyA).toMatch(/sitea\.com/i);
    expect(keyB).toMatch(/siteb\.com/i);
  });
});

describe('linkedInPostingOf', () => {
  const GREENHOUSE = 'https://boards.greenhouse.io/acme/jobs/1';

  it('takes the first LinkedIn posting among the urls over the url, as its id-only link', () => {
    const job = {
      urls: [
        GREENHOUSE,
        'https://de.linkedin.com/jobs/view/react-dev-at-acme-123',
        'https://www.linkedin.com/jobs/view/456/',
      ],
      url: 'https://www.linkedin.com/jobs/view/789/',
    };
    expect(linkedInPostingOf(job)).toBe('https://www.linkedin.com/jobs/view/123/');
  });

  it('falls back to the url when no address in urls is a LinkedIn posting', () => {
    const job = { urls: [GREENHOUSE], url: 'https://www.linkedin.com/jobs/view/7?trk=feed' };
    expect(linkedInPostingOf(job)).toBe('https://www.linkedin.com/jobs/view/7/');
  });

  it('is null for another board, a LinkedIn page that is no posting, and a string that is no URL', () => {
    const job = {
      urls: [GREENHOUSE, 'https://www.linkedin.com/company/acme/', 'not a url'],
      url: 'https://evil.test/jobs/view/1',
    };
    expect(linkedInPostingOf(job)).toBeNull();
  });
});

describe('canonicalUrl', () => {
  it('drops the query string and keeps the rest', () => {
    expect(canonicalUrl('https://example.com/jobs/1?utm=x&ref=y')).toBe(
      'https://example.com/jobs/1',
    );
  });
  it('keeps a query param that is the job id', () => {
    expect(canonicalUrl('https://www.indeed.com/viewjob?jk=abc123def456&from=serp')).toBe(
      'https://www.indeed.com/viewjob?jk=abc123def456',
    );
    expect(canonicalUrl('https://www.levels.fyi/jobs?jobId=123456789&utm=x')).toBe(
      'https://www.levels.fyi/jobs?jobId=123456789',
    );
    // Two postings on one host must not share a key: hr-manager (Jobindex) and jobs.cz career sites.
    expect(
      canonicalUrl(
        'https://candidate.hr-manager.net/ApplicationInit.aspx?cid=3010&ProjectId=171557&x=1',
      ),
    ).toBe('https://candidate.hr-manager.net/ApplicationInit.aspx?ProjectId=171557');
    expect(canonicalUrl('https://acme.jobs.cz/vacancy-detail?r=detail&id=3920417756')).toBe(
      'https://acme.jobs.cz/vacancy-detail?id=3920417756',
    );
  });
  it('returns a non-URL unchanged', () => {
    expect(canonicalUrl('not a url')).toBe('not a url');
  });

  describe('a LinkedIn posting', () => {
    const KEY = 'https://www.linkedin.com/jobs/view/4487248728/';

    it('keys a country subdomain slug link by its id, as the extension sends it', () => {
      expect(
        canonicalUrl('https://uk.linkedin.com/jobs/view/react-developer-at-acme-4487248728'),
      ).toBe(KEY);
      expect(canonicalUrl('https://br.linkedin.com/jobs/view/dev-4487248728/')).toBe(KEY);
      expect(canonicalUrl('https://linkedin.com/jobs/view/dev-4487248728')).toBe(KEY);
    });

    it('keys a percent-encoded slug by its id', () => {
      expect(
        canonicalUrl(
          'https://fr.linkedin.com/jobs/view/d%C3%A9veloppeur-full-stack-web-mobile-h-f-at-viasant%C3%A9-mutuelle-4487248728',
        ),
      ).toBe(KEY);
    });

    it('keys the id-only link the same with or without a trailing slash or a query', () => {
      expect(canonicalUrl(KEY)).toBe(KEY);
      expect(canonicalUrl('https://www.linkedin.com/jobs/view/4487248728')).toBe(KEY);
      expect(canonicalUrl('https://www.linkedin.com/jobs/view/4487248728/?refId=x&trk=y')).toBe(
        KEY,
      );
      expect(canonicalUrl('https://uk.linkedin.com/jobs/view/dev-4487248728?position=1')).toBe(KEY);
    });

    it('leaves other LinkedIn paths and other hosts to the general rule', () => {
      expect(canonicalUrl('https://www.linkedin.com/jobs/search?keywords=react&f_WT=2')).toBe(
        'https://www.linkedin.com/jobs/search',
      );
      expect(canonicalUrl('https://example.com/jobs/view/dev-4487248728?x=1')).toBe(
        'https://example.com/jobs/view/dev-4487248728',
      );
      expect(canonicalUrl('https://notlinkedin.com/jobs/view/4487248728')).toBe(
        'https://notlinkedin.com/jobs/view/4487248728',
      );
    });
  });
});

describe('siteKey', () => {
  it('is the hostname', () => {
    expect(siteKey('https://www.indeed.com/viewjob?jk=1')).toBe('www.indeed.com');
  });
});

describe('matchesBlacklistedUrl', () => {
  it('returns the entry a host falls under, www. ignored', () => {
    expect(matchesBlacklistedUrl('https://www.instagram.com/reel/x/', ['instagram.com'])).toBe(
      'instagram.com',
    );
  });

  it('covers subdomains of a host entry', () => {
    expect(matchesBlacklistedUrl('https://m.facebook.com/x', ['facebook.com'])).toBe(
      'facebook.com',
    );
  });

  it('does not match a host that only contains or prefixes the entry', () => {
    expect(matchesBlacklistedUrl('https://notinstagram.com/x', ['instagram.com'])).toBeNull();
    expect(matchesBlacklistedUrl('https://instagram.com.evil.io/', ['instagram.com'])).toBeNull();
  });

  it('narrows a host to a path prefix on whole segments', () => {
    const list = ['linkedin.com/posts'];
    expect(matchesBlacklistedUrl('https://www.linkedin.com/posts/abc', list)).toBe(
      'linkedin.com/posts',
    );
    expect(matchesBlacklistedUrl('https://www.linkedin.com/posts', list)).toBe(
      'linkedin.com/posts',
    );
    expect(matchesBlacklistedUrl('https://www.linkedin.com/jobs/view/1', list)).toBeNull();
    expect(matchesBlacklistedUrl('https://www.linkedin.com/postsx', list)).toBeNull();
  });

  it('reads an entry written as a URL, returning it as written', () => {
    expect(
      matchesBlacklistedUrl('https://tiktok.com/@a/video/1', ['https://www.TikTok.com/']),
    ).toBe('https://www.TikTok.com/');
  });

  it('ignores the port', () => {
    expect(matchesBlacklistedUrl('http://localhost:4321/blocked/1', ['localhost/blocked'])).toBe(
      'localhost/blocked',
    );
  });

  it('matches nothing for an unparsable link, an empty list or blank entries', () => {
    expect(matchesBlacklistedUrl('not a url', ['x.com'])).toBeNull();
    expect(matchesBlacklistedUrl('https://x.com/a', [])).toBeNull();
    expect(matchesBlacklistedUrl('https://x.com/a', ['  '])).toBeNull();
    expect(matchesBlacklistedUrl('https://x.com/a', ['  ', 'x.com'])).toBe('x.com');
  });
});

describe('matchesBlacklistedUrl with a * wildcard', () => {
  const uploads = ['*/wp-content/uploads/*'];

  it('matches the pattern anywhere it fits host and path, * spanning slashes', () => {
    expect(
      matchesBlacklistedUrl('https://abusix.com/wp-content/uploads/2023/11/Jamie.png', uploads),
    ).toBe('*/wp-content/uploads/*');
    expect(matchesBlacklistedUrl('https://www.cpa.ca/blog/wp-content/uploads/a', uploads)).toBe(
      '*/wp-content/uploads/*',
    );
  });

  it('anchors the pattern at both ends', () => {
    expect(matchesBlacklistedUrl('https://x.com/wp-content/uploadsx/a', uploads)).toBeNull();
    expect(matchesBlacklistedUrl('https://x.com/a.pdf', ['*.pdf'])).toBe('*.pdf');
    expect(matchesBlacklistedUrl('https://x.com/a.pdf.html', ['*.pdf'])).toBeNull();
  });

  it('reads every other character literally', () => {
    expect(matchesBlacklistedUrl('https://x.com/apdf', ['*.pdf'])).toBeNull();
    expect(matchesBlacklistedUrl('https://x.com/jobs/1', ['x.com/jobs/(1)*'])).toBeNull();
  });

  it('ignores case, the query, the scheme and www. on both sides', () => {
    expect(
      matchesBlacklistedUrl('https://www.X.com/Files/A.PDF?download=1', [
        'https://www.x.com/*.pdf',
      ]),
    ).toBe('https://www.x.com/*.pdf');
  });

  it('reads a trailing slash on either side as absent', () => {
    expect(matchesBlacklistedUrl('https://x.com/team/careers/', ['*/careers'])).toBe('*/careers');
    expect(matchesBlacklistedUrl('https://x.com/team/careers', ['*/careers/'])).toBe('*/careers/');
  });
});

describe('fileLinkExtension', () => {
  it('names the extension of a document or image link, whatever its case or query', () => {
    expect(fileLinkExtension('https://cpa.ca/wp-content/uploads/2026/09/Job-Posting.pdf')).toBe(
      'pdf',
    );
    expect(fileLinkExtension('https://x.com/team/Larry.PNG?ver=2')).toBe('png');
    expect(fileLinkExtension('https://x.com/careers/role.docx')).toBe('docx');
  });

  it('reads a page, a bare word or a host that looks like a file as no file', () => {
    expect(fileLinkExtension('https://x.com/jobs/role.html')).toBeNull();
    expect(fileLinkExtension('https://x.com/jobs/12345')).toBeNull();
    expect(fileLinkExtension('https://x.com/careers/pdf')).toBeNull();
    expect(fileLinkExtension('https://x.com/a.pdf/')).toBeNull();
    expect(fileLinkExtension('https://report.pdf/')).toBeNull();
    expect(fileLinkExtension('https://x.com/view?file=a.pdf')).toBeNull();
    expect(fileLinkExtension('not a url.pdf')).toBeNull();
  });
});

describe('matchesBlacklistedUrl with a re: entry', () => {
  const dated = String.raw`re:/(19|20)\d\d/[01]\d/`;

  it('searches host and path with the expression, returning the entry as written', () => {
    expect(
      matchesBlacklistedUrl(
        'https://www.yankodesign.com/2026/10/20/sunseekers-mower-has-lidar-vision/',
        [dated],
      ),
    ).toBe(dated);
    expect(
      matchesBlacklistedUrl('https://job-boards.greenhouse.io/acme/jobs/4456683009', [dated]),
    ).toBeNull();
    expect(matchesBlacklistedUrl('https://x.com/2026-10-frontend/', [dated])).toBeNull();
  });

  it('keeps its anchors and ignores case, www. and the query', () => {
    expect(matchesBlacklistedUrl('https://blog.google/x', [String.raw`re:^blog\.`])).toBe(
      String.raw`re:^blog\.`,
    );
    expect(matchesBlacklistedUrl('https://www.blog.google/x', [String.raw`re:^blog\.`])).toBe(
      String.raw`re:^blog\.`,
    );
    expect(matchesBlacklistedUrl('https://myblog.com/x', [String.raw`re:^blog\.`])).toBeNull();
    expect(matchesBlacklistedUrl('https://x.com/Blog/A', ['re:/BLOG/'])).toBe('re:/BLOG/');
    expect(matchesBlacklistedUrl('https://x.com/a?from=blog', ['re:blog'])).toBeNull();
  });

  it('keeps an upper-case class distinct from its lower-case one', () => {
    const entry = String.raw`re:/\D\d$`;
    expect(matchesBlacklistedUrl('https://x.com/a1', [entry])).toBe(entry);
    expect(matchesBlacklistedUrl('https://x.com/11', [entry])).toBeNull();
  });

  // Each would otherwise throw on every link, or drop every link.
  it('matches nothing for a pattern that does not compile, is empty or matches any text', () => {
    for (const entry of ['re:(', 're:', 're:  ', 're:x*', 're:/', 're:.']) {
      expect(matchesBlacklistedUrl('https://x.com/a', [entry]), entry).toBeNull();
    }
    expect(matchesBlacklistedUrl('https://x.com/a', ['re:(', 'x.com'])).toBe('x.com');
  });
});
