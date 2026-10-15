import * as cheerio from 'cheerio';
import { clampApplyForm, type ApplyQuestion } from '@postingwatch/core/apply-questions';
import * as fmt from '@postingwatch/core/log-formats';
import { htmlToText } from '../handlers/detail-page.js';
import { list, record, str } from './providers.js';

/** Where a posting's apply form is read, and how its payload becomes the employer's own questions. */
type FormRequest = {
  url: string;
  init?: RequestInit;
  /** The form sits in a page's source, so `parse` gets the HTML rather than JSON. */
  format?: 'html';
  parse: (payload: unknown) => ApplyQuestion[];
};

type ApplyFormSource = {
  vendor: string;
  host: RegExp;
  /** A posting's path on that host; its groups are what `request` builds the form's address from. */
  path: RegExp;
  request: (posting: URL, ids: string[]) => FormRequest;
};

// The e2e fixture server answers as `<vendor host>.localhost`, as it does for a handler, and a
// form is asked on the posting's own origin (Greenhouse: beside it), so a test never reaches a vendor.
const vendorHost = (posting: URL): string => posting.hostname.replace(/\.localhost$/i, '');

// Every posting waits on its form before it is submitted, so a hung vendor must not hold a run.
const FORM_TIMEOUT_MS = 5_000;

// A plain yes/no adds nothing to the question it answers.
const isYesNo = (options: string[]): boolean =>
  options.length === 2 && options.every((o) => /^(yes|no)$/i.test(o));

/** One form question, its label and choices flattened to single-line text. */
function applyQuestion(label: string, isRequired: boolean, options: string[]): ApplyQuestion[] {
  const text = (s: string) => s.replace(/\s+/g, ' ').trim();
  const choices = options.map(text).filter(Boolean);
  if (!text(label)) return [];
  return [
    {
      label: text(label),
      isRequired,
      ...(choices.length > 0 && !isYesNo(choices) ? { options: choices } : {}),
    },
  ];
}

const parseJson = (text: string | undefined): unknown => {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return null;
  }
};

/** The employer's own are `question_<id>` fields; the rest are name, contact and uploads,
 *  and the EEO survey and location autocomplete sit in other keys. */
const greenhouseQuestions = (payload: unknown): ApplyQuestion[] =>
  list(record(payload)?.questions).flatMap((raw) => {
    const q = record(raw);
    const fields = list(q?.fields).map(record);
    const isOwn = fields.some(
      (f) => str(f?.name).startsWith('question_') && str(f?.type) !== 'input_file',
    );
    if (!q || !isOwn) return [];
    const options = fields.flatMap((f) => list(f?.values).map((v) => str(record(v)?.label)));
    return applyQuestion(str(q.label), q.required === true, options);
  });

const ASHBY_FORM_QUERY =
  'query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) ' +
  '{ jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, ' +
  'jobPostingId: $jobPostingId) { applicationForm { sections { fieldEntries { field isRequired } } } } }';

/** Every field but Ashby's own (`_systemfield_` name, email, résumé, phone, location) and uploads.
 *  A closed posting answers null, which is no form rather than a failure. */
function ashbyQuestions(payload: unknown): ApplyQuestion[] {
  const form = record(record(record(record(payload)?.data)?.jobPosting)?.applicationForm);
  const entries = list(form?.sections).flatMap((s) => list(record(s)?.fieldEntries));
  return entries.flatMap((raw) => {
    const entry = record(raw);
    const field = record(entry?.field);
    if (!field || str(field.path).startsWith('_systemfield_') || str(field.type) === 'File') {
      return [];
    }
    const options = list(field.selectableValues).map((v) => str(record(v)?.label));
    return applyQuestion(str(field.title), entry?.isRequired === true, options);
  });
}

/** An infobox is a notice to the applicant, not a question; a file is an upload. */
const recruiteeQuestions = (payload: unknown): ApplyQuestion[] =>
  list(record(record(payload)?.offer)?.open_questions).flatMap((raw) => {
    const q = record(raw);
    if (!q || ['infobox', 'file'].includes(str(q.kind))) return [];
    const options = list(q.open_question_options).map((o) => htmlToText(str(record(o)?.body)));
    return applyQuestion(htmlToText(str(q.body)), q.required === true, options);
  });

/** Each of the employer's cards ships its template as JSON in a hidden input; name, contact,
 *  links and the EEO survey are plain markup outside them. */
function leverQuestions(page: unknown): ApplyQuestion[] {
  const $ = cheerio.load(str(page));
  return $('input[name$="[baseTemplate]"]')
    .toArray()
    .flatMap((input) => list(record(parseJson($(input).attr('value')))?.fields))
    .flatMap((raw) => {
      const field = record(raw);
      if (!field || str(field.type) === 'file-upload') return [];
      const options = list(field.options).map((o) => str(record(o)?.text));
      return applyQuestion(str(field.text), field.required === true, options);
    });
}

/** `QA_` fields are the job's questions and `CA_` the account's; the rest is Workable's profile. */
const workableQuestions = (payload: unknown): ApplyQuestion[] =>
  list(payload)
    .flatMap((section) => list(record(section)?.fields))
    .flatMap((raw) => {
      const field = record(raw);
      if (!field || !/^(?:QA|CA)_/.test(str(field.id)) || str(field.type) === 'file') return [];
      const options = list(field.options).map((o) => str(record(o)?.value));
      return applyQuestion(str(field.label), field.required === true, options);
    });

// The page is a script, not JSON, but the server writes this one value as a single line of JSON.
const JOBVITE_FIELDS = /^\s*applyFields:\s*(\[.*\]),?\s*$/m;

/** Jobvite's own fields (name, contact, address) have negative ids, and 0 is a divider. */
const jobviteQuestions = (page: unknown): ApplyQuestion[] =>
  list(parseJson(JOBVITE_FIELDS.exec(str(page))?.[1])).flatMap((raw) => {
    const field = record(raw);
    if (!field || !(Number(field.fieldId) > 0)) return [];
    const options = list(field.values).map((v) => str(record(v)?.value));
    return applyQuestion(str(field.name), field.required === true, options);
  });

const UUID_POSTING = /^\/([^/]+)\/([0-9a-f-]{36})/i;

// Not here: SmartRecruiters asks its screening questions only once the applicant's details are
// posted, and LinkedIn Easy Apply, Workday and iCIMS need an account.
const APPLY_FORMS: ApplyFormSource[] = [
  {
    vendor: 'greenhouse',
    host: /^(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io$/i,
    path: /^\/([^/]+)\/jobs\/(\d+)/,
    // EU boards are served by the same boards-api.
    request: (posting, [token, id]) => {
      const api = posting.host.replace(
        /^[^.]+(?:\.eu)?\.greenhouse\.io/i,
        'boards-api.greenhouse.io',
      );
      return {
        url: `${posting.protocol}//${api}/v1/boards/${token}/jobs/${id}?questions=true`,
        parse: greenhouseQuestions,
      };
    },
  },
  {
    vendor: 'ashby',
    host: /^jobs\.ashbyhq\.com$/i,
    path: UUID_POSTING,
    // The board API leaves the form out; the posting page's own query has it, keyless.
    request: (posting, [org, id]) => ({
      url: `${posting.origin}/api/non-user-graphql?op=ApiJobPosting`,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          operationName: 'ApiJobPosting',
          variables: { organizationHostedJobsPageName: decodeURIComponent(org), jobPostingId: id },
          query: ASHBY_FORM_QUERY,
        }),
      },
      parse: ashbyQuestions,
    }),
  },
  {
    vendor: 'recruitee',
    host: /^[a-z0-9-]+\.recruitee\.com$/i,
    // A posting under a language path (`/l/cs/o/<slug>`) is the same offer.
    path: /^\/(?:l\/[a-z-]+\/)?o\/([^/]+)/i,
    request: (posting, [slug]) => ({
      url: `${posting.origin}/api/offers/${slug}`,
      parse: recruiteeQuestions,
    }),
  },
  {
    vendor: 'lever',
    host: /^jobs\.(?:eu\.)?lever\.co$/i,
    path: UUID_POSTING,
    request: (posting, [company, id]) => ({
      url: `${posting.origin}/${company}/${id}/apply`,
      format: 'html',
      parse: leverQuestions,
    }),
  },
  // The board's /view/<id> and a careers page's /j/<code> each answer on their own host.
  {
    vendor: 'workable',
    host: /^jobs\.workable\.com$/i,
    path: /^\/view\/([^/]+)/,
    request: (posting, [id]) => ({
      url: `${posting.origin}/api/v1/jobs/${id}/form`,
      parse: workableQuestions,
    }),
  },
  {
    vendor: 'workable',
    host: /^apply\.workable\.com$/i,
    path: /^\/(?:[^/]+\/)?j\/([^/]+)/,
    request: (posting, [code]) => ({
      url: `${posting.origin}/api/v1/jobs/${code}/form`,
      parse: workableQuestions,
    }),
  },
  {
    vendor: 'jobvite',
    host: /^jobs\.jobvite\.com$/i,
    path: /^\/([^/]+)\/job\/([^/]+)/,
    request: (posting, [company, id]) => ({
      url: `${posting.origin}/${company}/job/${id}/apply`,
      format: 'html',
      parse: jobviteQuestions,
    }),
  },
];

/** The form request of the first vendor that reads `url` as one of its postings, or null. */
function formRequestOf(url: string): { vendor: string; url: string; request: FormRequest } | null {
  const posting = URL.parse(url);
  if (!posting) return null;
  for (const source of APPLY_FORMS) {
    const ids = source.path.exec(posting.pathname)?.slice(1);
    if (!ids || !source.host.test(vendorHost(posting))) continue;
    try {
      return { vendor: source.vendor, url, request: source.request(posting, ids) };
    } catch {
      // A malformed escape in the path names no posting.
    }
  }
  return null;
}

/** The form of the first URL (landed, then listed) naming a vendor's posting; undefined when
 *  there is none or the vendor failed, since the posting is still classified on its text. */
export async function fetchApplyQuestions(
  ...urls: Array<string | undefined>
): Promise<ApplyQuestion[] | undefined> {
  const found = urls.flatMap((u) => (u ? (formRequestOf(u) ?? []) : []))[0];
  if (!found) return undefined;
  const { vendor, url, request } = found;
  const started = Date.now();
  const at = { vendor, url, form: request.url };
  try {
    const res = await fetch(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(FORM_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    const payload = request.format === 'html' ? await res.text() : await res.json();
    const questions = clampApplyForm(request.parse(payload));
    fmt.atsApplyFormRead.log({ ...at, questions: questions.length, ms: Date.now() - started });
    return questions.length > 0 ? questions : undefined;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    fmt.atsApplyFormFailed.log({ ...at, error, ms: Date.now() - started });
    return undefined;
  }
}
