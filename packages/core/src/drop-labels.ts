// No runtime imports: the dashboard and the extension bundle this file.
import type { GhostSignalId } from './types.js';

type Label = string | ((value: string) => string);

const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'code' });
const OTHER_LANGUAGE = 'Needs another language';

/** `description=DE` names the language a posting is written in; `required`, one it asks for. */
function languageLabel(value: string): string {
  const [, code] = value.split('=');
  return code ? `Written in ${languageNames.of(code.toLowerCase())}` : OTHER_LANGUAGE;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// By the code a stored reason starts with (`fmt.<drop>.reason` in log-formats.ts). The codes stay as
// stored, since logs and queries read them; only what a person sees goes through here.
const DROP_LABELS: Readonly<Record<string, Label>> = {
  'bot-challenge': 'Stopped by a captcha',
  'bot-block': 'Blocked by the site',
  'empty-page-text': 'Empty page',
  'no-keywords': 'No keywords found',
  keywords: (value) => `${value.replace('/', ' of ')} keywords`,
  workTypeMismatch: 'Wrong work type',
  'excluded-location': 'Excluded location',
  'not-allowed-location': 'Not in your locations',
  filter: (value) => capitalize(value.replace(/^region=/, '')),
  'simhash-dup': 'Duplicate',
  'stop-word': (value) => `Stop word: ${value}`,
  'blacklisted-company': (value) => `Blocked company: ${value}`,
  lang: languageLabel,
  requiresOtherLanguage: OTHER_LANGUAGE,
  isJob: 'Not a job posting',
  age: (value) => `Older than ${value.replace(/d$/, '')} days`,
  isRemote: 'Not remote',
  isRelevant: 'Not relevant',
  requiresGovEligibility: 'Needs citizenship or clearance',
  belowMinSalary: 'Below minimum salary',
  // The chip beside it names the signals.
  ghost: 'Likely ghost',
};

const REASON = /^(?:prescreen:)?([\w-]+)(?:[=> ](.*))?$/;

/** A stored drop reason in words, and its code. One with no label, such as an error message, stays as it is. */
export function readDropReason(reason: string): { code: string; label: string } {
  const [, code = '', value = ''] = REASON.exec(reason) ?? [];
  const label = Object.hasOwn(DROP_LABELS, code) ? DROP_LABELS[code] : reason;
  return { code, label: typeof label === 'string' ? label : label(value) };
}

export const GHOST_SIGNAL_LABELS: Readonly<Record<GhostSignalId, string>> = {
  closed: 'Closed early',
  intermediary: 'Posted for another company',
  reposted: 'Posted again',
  stale: 'Open a long time',
  evergreen: 'Not a current opening',
  template: "Written by LinkedIn's generator",
  sibling: 'Same role listed before',
  newUrl: 'Listed again at a new address',
  model: 'Checked by AI',
};
