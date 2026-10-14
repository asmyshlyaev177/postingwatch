// Split out of notifier.tsx so the ~80 MB @react-email graph loads only when an
// email is rendered, not on every run through the scheduler import chain.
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
import { getRunId } from './debug.js';
import { formatPosted } from './format-date.js';
import type { Entry, SiteResult } from './types.js';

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
        These sites redirected to a login page. Sign in manually so PostingWatch can resume.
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

function PostingWatchEmail({ results }: { results: SiteResult[] }) {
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
                PostingWatch — {total} new job{total === 1 ? '' : 's'}
              </Heading>
            </Section>
          )}
          {withNew.map((r) => (
            <SiteSection key={r.site.url} result={r} />
          ))}
          <AuthSection results={results} />
          <BotBlockedSection results={results} />
          <Hr style={{ borderColor: '#eeeeee', margin: '16px 0' }} />
          <Text style={styles.footer}>
            Sent by PostingWatch · {new Date().toLocaleString()} · Run {getRunId()}
          </Text>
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

/** Render the notification email to an HTML string. */
export function renderEmailHtml(results: SiteResult[]): Promise<string> {
  return render(<PostingWatchEmail results={results} />);
}
