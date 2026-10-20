import { execFile } from 'node:child_process';
import nodemailer from 'nodemailer';
import desktop from 'node-notifier';
import { config } from './config.js';
import { getRunId, log } from './debug.js';
import { formatPosted } from './format-date.js';
import type { Entry, SiteResult } from './types.js';

// ── Desktop ────────────────────────────────────────────────────────────────────

// Title and message arrive as arguments, so nothing in them is ever read as AppleScript.
const MAC_NOTIFICATION = [
  '-e',
  'on run argv',
  '-e',
  'display notification (item 2 of argv) with title (item 1 of argv)',
  '-e',
  'end run',
];

const warnIfFailed = (err: unknown): void => {
  if (err) log(`[notifier] no desktop notification: ${String(err)}`, 'warn');
};

/**
 * Best-effort popup, for what the user must see mid-run rather than in the end-of-run email:
 * notify-send on Linux, Notification Center on macOS, a toast on Windows. Never throws, never blocks.
 */
export function notifyDesktop(
  title: string,
  message: string,
  timeoutMs = 10_000,
  platform: NodeJS.Platform = process.platform,
): void {
  try {
    // node-notifier's macOS helper is built for Intel only, and an Apple Silicon Mac without
    // Rosetta cannot run it; osascript runs on both.
    if (platform === 'darwin') {
      execFile('/usr/bin/osascript', [...MAC_NOTIFICATION, title, message], warnIfFailed);
      return;
    }
    const notification = {
      title,
      message,
      timeout: Math.max(1, Math.round(timeoutMs / 1000)),
      // notify-send's flags, which node-notifier drops on Windows. KDE ignores the timeout at
      // critical urgency; the transient hint keeps the popup out of the tray.
      urgency: 'normal',
      hint: 'int:transient:1',
      'app-name': 'PostingWatch',
    };
    desktop.notify(notification, warnIfFailed);
  } catch {
    // ignore
  }
}

// ── Plain text builder ─────────────────────────────────────────────────────────

export function buildText(results: SiteResult[]): string {
  const parts: string[] = [];

  const withNew = results.filter((r) => r.newEntries.length > 0);
  const hasAnything =
    withNew.length > 0 || results.some((r) => r.authRequired) || results.some((r) => r.botBlocked);
  if (!hasAnything) return '';

  if (withNew.length > 0) {
    parts.push('=== New Jobs ===\n');
    for (const r of withNew) {
      parts.push(r.site.name);
      for (const e of r.newEntries) {
        const meta = [e.company, e.location, formatPosted(e.posted)].filter(Boolean).join(' · ');
        parts.push(
          `  • ${e.title ?? e.id}${meta ? `  (${meta})` : ''}${e.url ? `\n    ${e.url}` : ''}`,
        );
      }
    }
  }

  const authSites = results.filter((r) => r.authRequired);
  if (authSites.length > 0) {
    parts.push('\n=== Login Required ===\n');
    for (const r of authSites) {
      const redirect =
        r.landedUrl && r.landedUrl !== r.site.url ? `\n  (landed: ${r.landedUrl})` : '';
      parts.push(`  ${r.site.name}: ${r.site.url}${redirect}`);
    }
    parts.push('\nPlease sign in manually so PostingWatch can resume monitoring these sites.');
  }

  const botSites = results.filter((r) => r.botBlocked);
  if (botSites.length > 0) {
    parts.push('\n=== Bot Protection ===\n');
    for (const r of botSites) {
      parts.push(`  ${r.site.name}: ${r.site.url}`);
    }
    parts.push('\nThese sites showed a bot/CAPTCHA challenge. Visit them manually.');
  }

  parts.push(`\n— Run ${getRunId()}`);

  return parts.join('\n\n');
}

// ── Telegram ──────────────────────────────────────────────────────────────────

function buildTelegramMessage(results: SiteResult[]): string {
  const parts: string[] = [];

  const withNew = results.filter((r) => r.newEntries.length > 0);
  if (withNew.length > 0) {
    const total = withNew.reduce((s, r) => s + r.newEntries.length, 0);
    parts.push(`<b>PostingWatch — ${total} new job${total === 1 ? '' : 's'}</b>`);
    for (const r of withNew) {
      parts.push(`\n<b>${r.site.name}</b>`);
      for (const e of r.newEntries) {
        const meta = [e.company, e.location, formatPosted(e.posted)].filter(Boolean).join(' · ');
        const title = e.title ?? e.id;
        const line = e.url ? `• <a href="${e.url}">${title}</a>` : `• ${title}`;
        parts.push(meta ? `${line}\n  <i>${meta}</i>` : line);
      }
    }
  }

  const authSites = results.filter((r) => r.authRequired);
  if (authSites.length > 0) {
    parts.push('\n⚠️ <b>Login Required</b>');
    for (const r of authSites) {
      parts.push(`• <a href="${r.site.url}">${r.site.name}</a>`);
    }
  }

  const botSites = results.filter((r) => r.botBlocked);
  if (botSites.length > 0) {
    parts.push('\n⚠️ <b>Bot Protection</b>');
    for (const r of botSites) {
      parts.push(`• <a href="${r.site.url}">${r.site.name}</a>`);
    }
  }

  return parts.join('\n');
}

function maskToken(token: string): string {
  const colon = token.indexOf(':');
  if (colon === -1) return `***${token.slice(-4)}`;
  return `${token.slice(0, colon)}:***${token.slice(-4)}`;
}

async function telegramRequest(botToken: string, method: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${config.telegram.apiBase}/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as { ok: boolean; description?: string; result?: unknown };
  if (!json.ok) {
    throw new Error(
      `Telegram ${method} error ${res.status}: ${json.description ?? JSON.stringify(json)}`,
    );
  }
  return json.result;
}

/** A channel sends when it is switched on and holds what it needs. */
export const isTelegramEnabled = (): boolean =>
  config.telegram.enabled && Boolean(config.telegram.botToken && config.telegram.chatId);

export const isEmailEnabled = (): boolean => config.notify.enabled && Boolean(config.notify.to);

export async function sendEntryTelegram(entry: Entry, siteName: string): Promise<void> {
  const { botToken, chatId } = config.telegram;
  if (!isTelegramEnabled()) return;

  const title = entry.title ?? entry.id;
  const meta = [entry.company, entry.location, entry.posted ? formatPosted(entry.posted) : '']
    .filter(Boolean)
    .join(' · ');
  const heading = entry.url ? `<a href="${entry.url}">${title}</a>` : title;
  const text = [`🆕 <b>${heading}</b>`, meta && `<i>${meta}</i>`, `via ${siteName}`]
    .filter(Boolean)
    .join('\n');

  await telegramRequest(botToken, 'sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });
  log(`[notifier] Telegram entry sent: "${title}" → chat ${chatId}`);
}

async function sendTelegram(results: SiteResult[]): Promise<void> {
  const { botToken, chatId } = config.telegram;
  if (!isTelegramEnabled()) {
    log('[notifier] Telegram is off or missing its token/chat id — skipping', 'warn');
    return;
  }

  log(`[notifier] Telegram: verifying token ${maskToken(botToken)}, chat_id=${chatId}`);
  await telegramRequest(botToken, 'getMe');

  const text = buildTelegramMessage(results);
  await telegramRequest(botToken, 'sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });

  log(`[notifier] Telegram message sent → chat ${chatId}`);
}

async function sendEmail(results: SiteResult[]): Promise<void> {
  if (!isEmailEnabled()) {
    log('[notifier] email is off or has no NOTIFY_TO — skipping', 'warn');
    return;
  }

  const withNew = results.filter((r) => r.newEntries.length > 0);
  const authSites = results.filter((r) => r.authRequired);
  const botSites = results.filter((r) => r.botBlocked);

  const subjectParts: string[] = [];
  if (withNew.length > 0) {
    const total = withNew.reduce((s, r) => s + r.newEntries.length, 0);
    subjectParts.push(
      `${total} new job${total === 1 ? '' : 's'} on ${withNew.map((r) => r.site.name).join(', ')}`,
    );
  }
  if (authSites.length > 0) {
    subjectParts.push(`login required on ${authSites.map((r) => r.site.name).join(', ')}`);
  }
  if (botSites.length > 0) {
    subjectParts.push(`bot challenge on ${botSites.map((r) => r.site.name).join(', ')}`);
  }

  // Lazy-load the react-email template so its ~80 MB module graph only enters
  // memory when an email is actually being rendered (see email-template.tsx).
  const { renderEmailHtml } = await import('./email-template.js');
  const html = await renderEmailHtml(results);

  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    // Otherwise a man in the middle strips STARTTLS and the password goes out in clear text.
    requireTLS: !config.smtp.secure,
    ...(config.smtp.user ? { auth: { user: config.smtp.user, pass: config.smtp.pass } } : {}),
  });

  await transport.sendMail({
    from: config.notify.from,
    to: config.notify.to,
    subject: `PostingWatch: ${subjectParts.join(' | ')}`,
    text: buildText(results),
    html,
  });

  log(`[notifier] Email sent → ${config.notify.to}`);
}

// ── Entry point ───────────────────────────────────────────────────────────────

export async function sendNotification(
  results: SiteResult[],
  opts?: { skipTelegram?: boolean; skipEmail?: boolean },
): Promise<void> {
  const withNew = results.filter((r) => r.newEntries.length > 0);
  const authSites = results.filter((r) => r.authRequired);
  const botSites = results.filter((r) => r.botBlocked);

  if (withNew.length === 0 && authSites.length === 0 && botSites.length === 0) return;

  const hasTelegram = isTelegramEnabled();
  const hasEmail = isEmailEnabled();

  if (!hasTelegram && !hasEmail) {
    log('[notifier] No notification channel is on — nothing sent', 'warn');
    return;
  }

  if (hasTelegram && !opts?.skipTelegram) {
    try {
      await sendTelegram(results);
      return;
    } catch (err) {
      log(`[notifier] Telegram failed: ${err} — falling back to email`, 'warn');
    }
  }

  if (hasEmail && !opts?.skipEmail) {
    await sendEmail(results);
  }
}
