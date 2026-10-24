import type { JobDetail } from '../api';

// PostingFit's dev address until app.postingfit.com ships.
const POSTINGFIT_URL = 'http://localhost:3000';

// PostingFit's schema refuses a longer field, which would kill the whole link; zod's max counts UTF-16 units, as `slice` does.
export const MAX_CHARS = {
  url: 2048,
  site: 253,
  title: 500,
  company: 500,
  posted: 500,
  location: 500,
  body: 65_536,
} as const;

type HandoffBody = { description: string; text?: never } | { text: string; description?: never };

/** Format v1 of postingfit plan/handoff.md; a change to it bumps `v` in both repos. */
export type HandoffPayload = {
  v: 1;
  url: string;
  site: string;
  title?: string;
  company?: string;
  posted?: string;
  location?: string;
  workTypes?: JobDetail['facts']['workTypes'];
} & HandoffBody;

const cap = (field: keyof typeof MAX_CHARS, value: string | null | undefined) =>
  value == null ? undefined : value.slice(0, MAX_CHARS[field]);

// The spec sends the page text only when there is no parsed body; blank counts as none, as PostingFit trims before checking.
function bodyOf({ description, text }: JobDetail['facts']): HandoffBody | null {
  if (description?.trim()) return { description: description.slice(0, MAX_CHARS.body) };
  if (text?.trim()) return { text: text.slice(0, MAX_CHARS.body) };
  return null;
}

type WithoutUndefined<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

// Typed per key, so a header field of the wrong type fails at the payload rather than hiding behind a cast there.
const omitUndefined = <T extends object>(o: T): WithoutUndefined<T> =>
  Object.fromEntries(
    Object.entries(o).filter(([, value]) => value !== undefined),
  ) as WithoutUndefined<T>;

/** The posting as PostingFit takes it, with no key left null or undefined; null when it has no body to send. */
export function handoffPayloadOf(job: JobDetail): HandoffPayload | null {
  const body = bodyOf(job.facts);
  if (!body) return null;
  const header = {
    title: cap('title', job.title),
    company: cap('company', job.company),
    posted: cap('posted', job.posted),
    location: cap('location', job.facts.location),
    workTypes: job.facts.workTypes,
  };
  return {
    v: 1,
    url: job.url.slice(0, MAX_CHARS.url),
    site: job.site.slice(0, MAX_CHARS.site),
    ...omitUndefined(header),
    ...body,
  };
}

/** JSON, deflated raw and written as unpadded base64url, the form a URL fragment carries. */
export async function encodeHandoff(payload: HandoffPayload): Promise<string> {
  const json = new Blob([JSON.stringify(payload)]).stream();
  const deflated = new Response(json.pipeThrough(new CompressionStream('deflate-raw')));
  const bytes = new Uint8Array(await deflated.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function postingfitTailorUrl(payload: HandoffPayload): Promise<string> {
  return `${POSTINGFIT_URL}/new#p=${await encodeHandoff(payload)}`;
}
