import { describe, it, expect, afterEach } from 'vitest';
import { config } from '@postingwatch/core/config';
import { readPostingLink } from '#src/posting-link.js';

const blacklist = config.blacklistedUrls;
afterEach(() => {
  config.blacklistedUrls = blacklist;
});

describe('readPostingLink', () => {
  it('reads an apply form as its posting, keyed as the store records it', () => {
    const link = readPostingLink('https://jobs.lever.co/acme/1234-abcd/apply?utm_source=x');
    expect(link).toMatchObject({
      kind: 'posting',
      posting: 'https://jobs.lever.co/acme/1234-abcd',
      key: 'https://jobs.lever.co/acme/1234-abcd',
    });
  });

  it('reads a Workable feed address as its posting page', () => {
    const link = readPostingLink(
      'https://jobs.workable.com/jobs/0f8fad5b-d9cb-469f-a165-70867728950e.md',
    );
    expect(link).toMatchObject({
      kind: 'posting',
      posting: 'https://jobs.workable.com/view/0f8fad5b-d9cb-469f-a165-70867728950e',
    });
  });

  it('reads an iCIMS job link as the document inside its iframe, keyed without the frame flag', () => {
    const link = readPostingLink(
      'https://careers-acme.icims.com/jobs/386793/386793/job?mobile=false&width=753&needsRedirect=false',
    );
    expect(link).toMatchObject({
      kind: 'posting',
      posting: 'https://careers-acme.icims.com/jobs/386793/job?in_iframe=1',
      key: 'https://careers-acme.icims.com/jobs/386793/job',
    });
  });

  it('names the blacklist entry a posting matches', () => {
    config.blacklistedUrls = ['github.com'];
    expect(readPostingLink('https://github.com/acme/jobs/1')).toMatchObject({
      kind: 'blacklisted',
      entry: 'github.com',
    });
  });

  it('names the extension of a file link', () => {
    expect(readPostingLink('https://acme.com/careers/role.pdf')).toMatchObject({
      kind: 'file',
      extension: 'pdf',
    });
  });
});
