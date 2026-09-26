/**
 * Plain server-rendered pages for the scenarios that mimic one board's markup.
 * The React fixture app stays the generic board; these answer before it.
 */

import type { Request, Response, NextFunction, RequestHandler } from 'express';

export interface Posting {
  id: string;
  title: string;
  company: string;
}

// Each posting draws its own sentences: postings sharing one template fingerprint
// alike, and the classifier's simhash dedup merges them as reposts.
const SENTENCES = [
  'You will build React and TypeScript interfaces used by thousands of customers every day.',
  'The team ships to production several times a day behind feature flags and careful reviews.',
  'Our checkout flow handles payments in forty currencies and must never lose an order.',
  'You will own the design system, its tokens and its accessibility audits.',
  'We migrate a large Angular codebase to React one route at a time, with no big rewrite.',
  'Performance matters: we track Core Web Vitals for every release and fix regressions first.',
  'You will pair with designers on prototypes in Figma before a line of code is written.',
  'The data layer is GraphQL with persisted queries and a normalised client cache.',
  'Most of the product runs on Next.js with server components and edge rendering.',
  'We write end to end tests with Playwright and keep the suite under ten minutes.',
  'You will mentor two junior engineers and run the weekly frontend guild.',
  'Our customers are logistics companies that plan thousands of deliveries each morning.',
  'The maps team renders vector tiles in WebGL and needs someone who enjoys geometry.',
  'We build tools for accountants, so correctness beats novelty every single time.',
  'The editor is a collaborative rich text surface built on ProseMirror and CRDTs.',
  'You will instrument the onboarding funnel and run experiments with the growth team.',
  'We support offline mode, so service workers and sync conflicts are part of the job.',
  'Our billing pages must be clear enough that support tickets keep going down.',
  'You will help choose between micro frontends and a single application shell.',
  'The internal tools team serves two hundred support agents who live in our admin app.',
  'We are a team of nine engineers across four time zones and meet twice a week.',
  'Candidates need five years of professional frontend work and strong TypeScript.',
  'Experience with Node.js services and PostgreSQL is a plus for fullstack tickets.',
  'We pay in euros or dollars, offer equity, and fund a yearly learning budget.',
  'The interview is a call, a take-home exercise we review together, and a final chat.',
  'Search results are ranked in the browser, so you will tune a small inverted index.',
  'We publish our component library as open source and review outside contributions.',
  'Security reviews happen before launch, and you will fix what they find.',
  'The mobile web experience is half of our traffic and gets equal attention.',
  'You will write short design documents and circulate them before large changes.',
];

/** Mulberry32, seeded from the posting id, so a posting's text never changes. */
function seededRandom(id: string): () => number {
  let a = [...id].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0, 17);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Content words carry the fingerprint apart; the sentences share too many
// function words to do it alone.
const TERMS = (
  'react typescript graphql nextjs vite webpack storybook playwright cypress jest vitest ' +
  'postgres redis kafka docker kubernetes terraform lambda cloudflare vercel netlify stripe ' +
  'paypal adyen twilio sendgrid mapbox leaflet webgl threejs d3 recharts tailwind emotion ' +
  'prosemirror yjs automerge websockets webrtc serviceworkers indexeddb pwa lighthouse sentry ' +
  'datadog grafana prometheus opentelemetry launchdarkly segment amplitude mixpanel hotjar ' +
  'figma zeroheight auth0 okta keycloak oauth saml scim i18n l10n rtl a11y wcag aria ' +
  'invoicing payroll ledger reconciliation logistics routing warehouse telematics fleet ' +
  'insurance underwriting claims healthcare telehealth pharmacy scheduling booking ' +
  'marketplace auctions escrow lending mortgages brokerage portfolio compliance audit ' +
  'kyc aml sanctions analytics dashboards reporting forecasting pricing experimentation ' +
  'onboarding retention churn referrals notifications search ranking recommendations ' +
  'editor comments presence versioning exports imports spreadsheets charts calendars'
).split(' ');

const shuffled = <T>(xs: T[], random: () => number): T[] =>
  xs
    .map((x) => ({ x, k: random() }))
    .sort((a, b) => a.k - b.k)
    .map(({ x }) => x);

/** Long enough to load and parse (800+ chars of text), and it names the title. */
export function description(p: Posting): string {
  const random = seededRandom(p.id);
  const sentences = shuffled(SENTENCES, random).slice(0, 6);
  const terms = shuffled(TERMS, random).slice(0, 30).join(', ');
  return [
    `${p.company} is hiring a ${p.title} to join a fully remote team.`,
    ...sentences,
    `Day to day you will work with ${terms}.`,
  ].join(' ');
}

export function page(title: string, body: string, head = ''): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head>` +
    `<body>${body}</body></html>`
  );
}

export function jobPostingJsonLd(p: Posting, extra: Record<string, unknown> = {}): string {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: p.title,
    datePosted: new Date(Date.now() - 86_400_000).toISOString(),
    hiringOrganization: { '@type': 'Organization', name: p.company },
    jobLocationType: 'TELECOMMUTE',
    description: `<p>${description(p)}</p>`,
    ...extra,
  };
  return `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
}

/** Every scenario host resolves to this one server; a route answers only its own. */
export function onHost(host: string, handler: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) =>
    req.hostname === host ? handler(req, res, next) : next();
}

export const origin = (req: Request): string => `${req.protocol}://${req.get('host')}`;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
