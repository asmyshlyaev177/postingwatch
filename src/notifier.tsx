import * as chrono from 'chrono-node';
import { render } from '@react-email/render';
import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from '@react-email/components';
import nodemailer from 'nodemailer';
import { config } from './config.js';
import type { Entry, SiteResult } from './types.js';

// ── Date formatting ───────────────────────────────────────────────────────────

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

function formatPosted(posted: unknown): string {
  if (!posted || typeof posted !== 'string') return '';
  const parsed = chrono.parseDate(posted);
  if (!parsed) return posted;
  const diffDays = Math.round((parsed.getTime() - Date.now()) / 86_400_000);
  if (Math.abs(diffDays) < 1) return rtf.format(0, 'day'); // "today"
  if (Math.abs(diffDays) < 7) return rtf.format(diffDays, 'day');
  if (Math.abs(diffDays) < 30) return rtf.format(Math.round(diffDays / 7), 'week');
  return rtf.format(Math.round(diffDays / 30), 'month');
}

// ── Email template ────────────────────────────────────────────────────────────

function JobEntry({ entry }: { entry: Entry }) {
  const meta = [entry.company, entry.location, formatPosted(entry.posted)]
    .filter(Boolean)
    .join(' · ');

  return (
    <Section style={{ paddingBottom: 12 }}>
      {entry.url ? (
        <Link href={entry.url} style={styles.jobLink}>
          {entry.title ?? entry.id}
        </Link>
      ) : (
        <Text style={styles.jobLink}>{entry.title ?? entry.id}</Text>
      )}
      {meta && <Text style={styles.meta}>{meta}</Text>}
    </Section>
  );
}

function SiteSection({ result }: { result: SiteResult }) {
  return (
    <Section style={styles.card}>
      <Heading as="h2" style={styles.siteName}>
        {result.site.name}
      </Heading>
      {result.newEntries.map((e) => (
        <JobEntry key={e.url ?? e.id} entry={e} />
      ))}
    </Section>
  );
}

function AuthSection({ results }: { results: SiteResult[] }) {
  const authSites = results.filter((r) => r.authRequired);
  if (authSites.length === 0) return null;

  return (
    <Section style={{ ...styles.card, backgroundColor: '#fff8f8' }}>
      <Heading as="h2" style={{ ...styles.siteName, color: '#cc0000' }}>
        ⚠ Login Required
      </Heading>
      <Text style={{ color: '#555', marginBottom: 12 }}>
        These sites redirected to a login page. Sign in manually so JobBot can resume.
      </Text>
      {authSites.map((r) => (
        <Section key={r.site.url} style={{ paddingBottom: 8 }}>
          <Text style={{ margin: 0, fontWeight: 'bold' }}>{r.site.name}</Text>
          <Link href={r.site.url} style={{ color: '#cc0000' }}>
            {r.site.url}
          </Link>
          {r.landedUrl && r.landedUrl !== r.site.url && (
            <Text style={styles.meta}>Redirected to: {r.landedUrl}</Text>
          )}
        </Section>
      ))}
    </Section>
  );
}

function BotBlockedSection({ results }: { results: SiteResult[] }) {
  const botSites = results.filter((r) => r.botBlocked);
  if (botSites.length === 0) return null;

  return (
    <Section style={{ ...styles.card, backgroundColor: '#fffbf0' }}>
      <Heading as="h2" style={{ ...styles.siteName, color: '#996600' }}>
        ⚠ Bot Protection
      </Heading>
      <Text style={{ color: '#555', marginBottom: 12 }}>
        These sites showed a bot/CAPTCHA challenge. Visit them manually to check for new jobs.
      </Text>
      {botSites.map((r) => (
        <Section key={r.site.url} style={{ paddingBottom: 8 }}>
          <Text style={{ margin: 0, fontWeight: 'bold' }}>{r.site.name}</Text>
          <Link href={r.site.url} style={{ color: '#996600' }}>
            {r.site.url}
          </Link>
        </Section>
      ))}
    </Section>
  );
}

function JobBotEmail({ results }: { results: SiteResult[] }) {
  const withNew = results.filter((r) => r.newEntries.length > 0);
  const total = withNew.reduce((s, r) => s + r.newEntries.length, 0);
  const previewText =
    withNew.length > 0
      ? `${total} new job${total === 1 ? '' : 's'} found`
      : 'Login required on some sites';

  return (
    <Html>
      <Head />
      <Preview>{previewText}</Preview>
      <Body style={styles.body}>
        <Container style={styles.container}>
          {withNew.length > 0 && (
            <Section style={styles.header}>
              <Heading as="h1" style={styles.headerText}>
                JobBot — {total} new job{total === 1 ? '' : 's'}
              </Heading>
            </Section>
          )}
          {withNew.map((r) => (
            <SiteSection key={r.site.url} result={r} />
          ))}
          <AuthSection results={results} />
          <BotBlockedSection results={results} />
          <Hr style={{ borderColor: '#eeeeee', margin: '16px 0' }} />
          <Text style={styles.footer}>Sent by JobBot · {new Date().toLocaleString()}</Text>
        </Container>
      </Body>
    </Html>
  );
}

const styles = {
  body: { backgroundColor: '#f5f5f5', fontFamily: 'Arial, Helvetica, sans-serif' },
  container: { maxWidth: 600, margin: '0 auto', backgroundColor: '#f5f5f5' },
  header: { backgroundColor: '#1a73e8', padding: '20px 24px', borderRadius: '4px 4px 0 0' },
  headerText: { color: '#ffffff', fontSize: 22, margin: 0 },
  card: { backgroundColor: '#ffffff', padding: '16px 24px', marginBottom: 2 },
  siteName: { fontSize: 16, fontWeight: 'bold', color: '#111', marginBottom: 8, marginTop: 0 },
  jobLink: { color: '#1a73e8', fontWeight: 'bold', textDecoration: 'none', margin: 0 },
  meta: { color: '#555555', fontSize: 13, margin: '2px 0 0' },
  footer: { color: '#aaaaaa', fontSize: 12, textAlign: 'center' as const },
};

// ── Plain text builder ─────────────────────────────────────────────────────────

export function buildText(results: SiteResult[]): string {
  const parts: string[] = [];

  const withNew = results.filter((r) => r.newEntries.length > 0);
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
    parts.push('\nPlease sign in manually so JobBot can resume monitoring these sites.');
  }

  const botSites = results.filter((r) => r.botBlocked);
  if (botSites.length > 0) {
    parts.push('\n=== Bot Protection ===\n');
    for (const r of botSites) {
      parts.push(`  ${r.site.name}: ${r.site.url}`);
    }
    parts.push('\nThese sites showed a bot/CAPTCHA challenge. Visit them manually.');
  }

  return parts.join('\n\n');
}

// ── Entry point ───────────────────────────────────────────────────────────────

export async function sendNotification(results: SiteResult[]): Promise<void> {
  const withNew = results.filter((r) => r.newEntries.length > 0);
  const authSites = results.filter((r) => r.authRequired);
  const botSites = results.filter((r) => r.botBlocked);

  if (withNew.length === 0 && authSites.length === 0 && botSites.length === 0) return;

  if (!config.notify.to) {
    console.warn('[notifier] NOTIFY_TO not set — skipping email');
    return;
  }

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

  const html = await render(<JobBotEmail results={results} />);

  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.smtp.user, pass: config.smtp.pass },
  });

  await transport.sendMail({
    from: config.notify.from,
    to: config.notify.to,
    subject: `JobBot: ${subjectParts.join(' | ')}`,
    text: buildText(results),
    html,
  });

  console.log(`[notifier] Email sent → ${config.notify.to}`);
}
