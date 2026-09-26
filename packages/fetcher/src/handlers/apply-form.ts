const APPLY_SUFFIX = /\/(apply|application)\/?$/i;
// Two segments must survive, or "example.com/apply/" resolves to a board index.
const MIN_PATH_SEGMENTS = 2;

export function jobUrlFromApplyForm(url: string): string | null {
  try {
    const u = new URL(url);
    if (!APPLY_SUFFIX.test(u.pathname)) return null;
    const stripped = u.pathname.replace(APPLY_SUFFIX, '');
    if (stripped.split('/').filter(Boolean).length < MIN_PATH_SEGMENTS) return null;
    u.pathname = `${stripped}/`;
    u.search = '';
    u.hash = '';
    return u.href === url ? null : u.href;
  } catch {
    return null;
  }
}
