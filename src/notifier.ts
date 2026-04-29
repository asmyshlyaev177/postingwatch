import nodemailer from 'nodemailer';
import { config } from './config.js';
import type { SiteResult } from './types.js';

function buildTransport() {
  return nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.smtp.user, pass: config.smtp.pass },
  });
}

// ── HTML builders ────────────────────────────────────────────────────────────

function buildEntriesHtml(results: SiteResult[]): string {
  const withNew = results.filter((r) => r.newEntries.length > 0);
  if (withNew.length === 0) return '';

  const sections = withNew.map((r) => {
    const rows = r.newEntries
      .map((e) => {
        const link = e.url ? `<a href="${e.url}">${e.title ?? e.id}</a>` : (e.title ?? e.id);
        const meta = Object.entries(e)
          .filter(([k]) => !['id', 'title', 'url', 'description'].includes(k))
          .map(([k, v]) => `<small><b>${k}:</b> ${String(v)}</small>`)
          .join(' &nbsp;|&nbsp; ');
        const desc = e.description
          ? `<blockquote style="margin:.4em 0;color:#444;font-size:.9em;border-left:3px solid #ccc;padding-left:.6em">${String(e.description).slice(0, 600)}</blockquote>`
          : '';
        return `<li>${link}${meta ? `<br>${meta}` : ''}${desc}</li>`;
      })
      .join('\n');

    return `<h2 style="margin-bottom:4px">${r.site.name}</h2><ul>${rows}</ul>`;
  });

  return `<h1>JobBot — New Entries Found</h1>\n${sections.join('\n')}`;
}

function buildAuthHtml(results: SiteResult[]): string {
  const authSites = results.filter((r) => r.authRequired);
  if (authSites.length === 0) return '';

  const rows = authSites
    .map(
      (r) =>
        `<li><b>${r.site.name}</b> — <a href="${r.site.url}">${r.site.url}</a>` +
        (r.landedUrl && r.landedUrl !== r.site.url
          ? `<br><small style="color:#888">Redirected to: ${r.landedUrl}</small>`
          : '') +
        '</li>',
    )
    .join('\n');

  return `<h1 style="color:#c00">⚠ JobBot — Login Required</h1>
<p>The following sites redirected to a login page. Please sign in manually so JobBot can resume monitoring them.</p>
<ul>${rows}</ul>`;
}

function buildHtml(results: SiteResult[]): string {
  const entriesSection = buildEntriesHtml(results);
  const authSection = buildAuthHtml(results);
  const body = [entriesSection, authSection].filter(Boolean).join('<hr>\n');

  return `<!DOCTYPE html>
<html>
<body style="font-family:sans-serif;line-height:1.6;max-width:700px;margin:auto">
  ${body}
  <hr>
  <small style="color:#888">Sent by JobBot at ${new Date().toLocaleString()}</small>
</body>
</html>`;
}

// ── Text builders ─────────────────────────────────────────────────────────────

function buildText(results: SiteResult[]): string {
  const parts: string[] = [];

  const withNew = results.filter((r) => r.newEntries.length > 0);
  if (withNew.length > 0) {
    parts.push('=== New Entries ===\n');
    parts.push(
      ...withNew.map((r) => {
        const lines = r.newEntries.map(
          (e) =>
            `  • ${e.title ?? e.id}${e.url ? `\n    ${e.url}` : ''}` +
            (e.description ? `\n    ${String(e.description).slice(0, 200)}` : ''),
        );
        return `${r.site.name}\n${lines.join('\n')}`;
      }),
    );
  }

  const authSites = results.filter((r) => r.authRequired);
  if (authSites.length > 0) {
    parts.push('\n=== Login Required ===\n');
    parts.push(
      ...authSites.map(
        (r) =>
          `  ${r.site.name}: ${r.site.url}` +
          (r.landedUrl && r.landedUrl !== r.site.url ? `\n  (landed on: ${r.landedUrl})` : ''),
      ),
    );
    parts.push('\nPlease sign in manually so JobBot can resume monitoring these sites.');
  }

  return parts.join('\n\n');
}

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * Send an email if there are new entries or auth-wall failures.
 * No-ops silently when there is nothing to report.
 */
export async function sendNotification(results: SiteResult[]): Promise<void> {
  const withNew = results.filter((r) => r.newEntries.length > 0);
  const authSites = results.filter((r) => r.authRequired);

  if (withNew.length === 0 && authSites.length === 0) return;

  if (!config.notify.to) {
    console.warn('[notifier] NOTIFY_TO not set — skipping email');
    return;
  }

  const parts: string[] = [];
  if (withNew.length > 0) {
    const total = withNew.reduce((s, r) => s + r.newEntries.length, 0);
    parts.push(`${total} new entr${total === 1 ? 'y' : 'ies'} on ${withNew.map((r) => r.site.name).join(', ')}`);
  }
  if (authSites.length > 0) {
    parts.push(`login required on ${authSites.map((r) => r.site.name).join(', ')}`);
  }

  const transport = buildTransport();
  await transport.sendMail({
    from: config.notify.from,
    to: config.notify.to,
    subject: `JobBot: ${parts.join(' | ')}`,
    text: buildText(results),
    html: buildHtml(results),
  });

  console.log(`[notifier] Email sent → ${config.notify.to}`);
}
