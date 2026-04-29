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

function buildHtml(results: SiteResult[]): string {
  const sections = results
    .filter((r) => r.newEntries.length > 0)
    .map((r) => {
      const rows = r.newEntries
        .map((e) => {
          const link = e.url ? `<a href="${e.url}">${e.title ?? e.id}</a>` : (e.title ?? e.id);
          const details = Object.entries(e)
            .filter(([k]) => !['id', 'title', 'url'].includes(k))
            .map(([k, v]) => `<small><b>${k}:</b> ${String(v)}</small>`)
            .join(' &nbsp;|&nbsp; ');
          return `<li>${link}${details ? `<br>${details}` : ''}</li>`;
        })
        .join('\n');

      return `<h2>${r.site.name}</h2><ul>${rows}</ul>`;
    });

  return `<!DOCTYPE html>
<html>
<body style="font-family:sans-serif;line-height:1.6;max-width:700px;margin:auto">
  <h1>JobBot — New Entries Found</h1>
  ${sections.join('\n')}
  <hr>
  <small style="color:#888">Sent by JobBot at ${new Date().toISOString()}</small>
</body>
</html>`;
}

function buildText(results: SiteResult[]): string {
  return results
    .filter((r) => r.newEntries.length > 0)
    .map((r) => {
      const lines = r.newEntries.map(
        (e) => `  • ${e.title ?? e.id}${e.url ? `\n    ${e.url}` : ''}`,
      );
      return `${r.site.name}\n${lines.join('\n')}`;
    })
    .join('\n\n');
}

/** Send an email summarising all new entries. No-ops if there is nothing to report. */
export async function sendNotification(results: SiteResult[]): Promise<void> {
  const withNew = results.filter((r) => r.newEntries.length > 0);
  if (withNew.length === 0) return;

  if (!config.notify.to) {
    console.warn('[notifier] NOTIFY_TO not set — skipping email');
    return;
  }

  const totalNew = withNew.reduce((sum, r) => sum + r.newEntries.length, 0);
  const siteNames = withNew.map((r) => r.site.name).join(', ');

  const transport = buildTransport();
  await transport.sendMail({
    from: config.notify.from,
    to: config.notify.to,
    subject: `JobBot: ${totalNew} new entr${totalNew === 1 ? 'y' : 'ies'} on ${siteNames}`,
    text: buildText(withNew),
    html: buildHtml(withNew),
  });

  console.log(`[notifier] Email sent → ${config.notify.to} (${totalNew} entries)`);
}
