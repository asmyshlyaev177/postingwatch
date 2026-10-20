import { describe, it, expect, vi, beforeEach } from 'vitest';

const smtp = vi.hoisted(() => ({
  host: 'smtp.example.com',
  port: 587,
  secure: false,
  user: 'me@example.com',
  pass: 'app-password',
}));

vi.mock('#src/config.js', () => ({
  config: {
    dataDir: '/fake/data',
    notify: { enabled: true, to: 'me@example.com', from: 'PostingWatch <noreply@localhost>' },
    telegram: { enabled: false, botToken: '', chatId: '' },
    smtp,
  },
}));
vi.mock('#src/debug.js', () => ({ log: vi.fn(), getRunId: () => 'run' }));
vi.mock('#src/email-template.js', () => ({ renderEmailHtml: async () => '<p>jobs</p>' }));
vi.mock('nodemailer', () => ({
  default: { createTransport: vi.fn(() => ({ sendMail: vi.fn(async () => ({})) })) },
}));

import nodemailer from 'nodemailer';
import { sendNotification } from '#src/notifier.js';
import type { SiteResult } from '#src/types.js';

const results: SiteResult[] = [
  {
    site: {
      name: 'A',
      url: 'https://a.example',
      key: 'a',
      selector: 'body',
      waitMs: 0,
      enabled: true,
    },
    newEntries: [{ id: 'a:1', title: 'Engineer', url: 'https://a.example/1' }],
  },
];

const transportOptions = () => vi.mocked(nodemailer.createTransport).mock.calls[0]?.[0];

describe('the digest email transport', () => {
  beforeEach(() => vi.mocked(nodemailer.createTransport).mockClear());

  it('refuses to send without STARTTLS on a port that starts in plain text', async () => {
    smtp.secure = false;
    await sendNotification(results);

    expect(transportOptions()).toMatchObject({ secure: false, requireTLS: true });
  });

  it('connects over TLS from the start when secure is set', async () => {
    smtp.secure = true;
    await sendNotification(results);

    expect(transportOptions()).toMatchObject({ secure: true });
  });
});
