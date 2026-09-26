// Deterministic pre-filter for an absolute exclusion ("outside the UK"), which
// every eligibility prompt read as ordinary sponsorship language and passed.

// Held to 0 false positives across the fixtures (scripts/llm-bench/regex-check.ts).

// "unable/cannot/won't ... consider ... applicants/candidates ... outside"
const FORWARD_RE =
  /\b(?:unable|not able|cannot|can't|won't|will not)\b[^.!?]{0,60}\bconsider\b[^.!?]{0,60}\b(?:applicants?|candidates?|applications?)\b[^.!?]{0,60}\boutside\b/i;

// Reversed clause order: "applicants/candidates outside <Country> will
// not/cannot be considered".
const REVERSE_RE =
  /\b(?:applicants?|candidates?|applications?)\b[^.!?]{0,60}\boutside\b[^.!?]{0,60}\b(?:will not|won't|cannot|can't|are not|aren't|is not|isn't)\b[^.!?]{0,40}\bconsidered\b/i;

/** True when the posting text states an absolute "outside <Country>" exclusion. */
export function hasOutsideExclusion(text: string): boolean {
  return FORWARD_RE.test(text) || REVERSE_RE.test(text);
}
