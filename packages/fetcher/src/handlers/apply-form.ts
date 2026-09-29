// Each is the route an apply step adds to its posting's path. The lookahead
// keeps a trailing slash as listed: Workable's postings carry one, the rest never do.
const APPLY_STEPS = [
  /\/(?:apply|application)(?=\/?$)/i,
  // Workday opens its form on one of three sub-routes.
  /\/apply\/(?:applyManually|useMyLastApplication|autofillWithResume)(?=\/?$)/i,
  // Recruitee's candidate form.
  /\/c\/new(?=\/?$)/i,
  // iCIMS's login in front of the form; a bare /login is some account page.
  /(?<=\/job)\/login(?=\/?$)/i,
];
// Two segments must survive, or "example.com/apply/" resolves to a board index.
const MIN_PATH_SEGMENTS = 2;

/** The posting an apply-form URL belongs to, or `url` itself when it names no form. */
export function unwrapApplyForm(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const step = APPLY_STEPS.find((rx) => rx.test(u.pathname));
  if (!step) return url;
  const path = u.pathname.replace(step, '');
  if (path.split('/').filter(Boolean).length < MIN_PATH_SEGMENTS) return url;
  u.pathname = path;
  // The form's own state (a source tag, a session id), not the posting's.
  u.search = '';
  u.hash = '';
  return u.href;
}
