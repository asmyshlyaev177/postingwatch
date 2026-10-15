import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

import * as fmt from '@postingwatch/core/log-formats';
import { APPLY_FORM_LIMITS } from '@postingwatch/core/apply-questions';
import { fetchApplyQuestions } from '#src/ats/apply-forms.js';

interface Call {
  url: string;
  body?: unknown;
}

/** Answers each request whose URL starts with a route key, a string as the page itself and
 *  anything else as JSON; any other request gets a 404. */
function serveVendor(routes: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const hit = Object.entries(routes).find(([prefix]) => String(url).startsWith(prefix));
    if (!hit) return new Response('Not Found', { status: 404 });
    const body = typeof hit[1] === 'string' ? hit[1] : JSON.stringify(hit[1]);
    return new Response(body, { status: 200 });
  });
  return calls;
}

interface LoggedEvent {
  event: string;
  fields: Record<string, unknown>;
  level?: string;
}
let events: LoggedEvent[] = [];

beforeEach(() => {
  events = [];
  fmt.setLogEvent((event, fields, _msg, level) => events.push({ event, fields, level }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  fmt.setLogEvent(() => {});
});

describe('Greenhouse', () => {
  const field = (name: string, type: string, values: string[] = []) => ({
    name,
    type,
    values: values.map((label, value) => ({ label, value })),
  });

  it("reads the employer's own questions, not the standard fields, uploads or EEO survey", async () => {
    const calls = serveVendor({
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?questions=true': {
        questions: [
          { label: 'First Name', required: true, fields: [field('first_name', 'input_text')] },
          { label: 'Resume/CV', required: true, fields: [field('resume', 'input_file')] },
          {
            label: 'Are you legally authorized to work in the U.S.?',
            required: true,
            fields: [field('question_1', 'multi_value_single_select', ['Yes', 'No'])],
          },
          {
            label: 'Which state do you live in?',
            required: false,
            fields: [
              field('question_2', 'multi_value_single_select', ['Alabama', 'Outside the US']),
            ],
          },
          { label: 'Portfolio', required: false, fields: [field('question_3', 'input_file')] },
        ],
        location_questions: [{ label: 'Location (City)', required: false, fields: [] }],
        compliance: [{ type: 'eeoc', questions: [{ label: 'Gender', required: false }] }],
      },
    });

    const questions = await fetchApplyQuestions(
      'https://job-boards.greenhouse.io/acme/jobs/123?gh_src=li',
    );

    expect(calls.map((c) => c.url)).toEqual([
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?questions=true',
    ]);
    expect(questions).toEqual([
      { label: 'Are you legally authorized to work in the U.S.?', isRequired: true },
      {
        label: 'Which state do you live in?',
        isRequired: false,
        options: ['Alabama', 'Outside the US'],
      },
    ]);
  });
});

describe('Ashby', () => {
  const ID = '6ef8d155-1242-4d3d-881c-cbb4a2030a5c';

  it("asks the posting page's own form query, dropping system fields and uploads", async () => {
    const calls = serveVendor({
      'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting': {
        data: {
          jobPosting: {
            applicationForm: {
              sections: [
                {
                  fieldEntries: [
                    {
                      isRequired: true,
                      field: { title: 'Email', type: 'Email', path: '_systemfield_email' },
                    },
                    {
                      isRequired: true,
                      field: {
                        title: 'Where are you located?',
                        type: 'Location',
                        path: '_systemfield_location',
                      },
                    },
                    {
                      isRequired: false,
                      field: { title: 'Cover letter', type: 'File', path: 'a1' },
                    },
                    {
                      isRequired: true,
                      field: {
                        title: 'Are you currently a US Citizen?',
                        type: 'Boolean',
                        path: 'a2',
                      },
                    },
                    {
                      isRequired: true,
                      field: {
                        title: 'Which office?',
                        type: 'ValueSelect',
                        path: 'a3',
                        selectableValues: [
                          { label: 'Tbilisi', value: 't' },
                          { label: 'Remote', value: 'r' },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    });

    const questions = await fetchApplyQuestions(`https://jobs.ashbyhq.com/Acme%20Labs/${ID}`);

    expect(calls[0].body).toMatchObject({
      operationName: 'ApiJobPosting',
      variables: { organizationHostedJobsPageName: 'Acme Labs', jobPostingId: ID },
    });
    expect(questions).toEqual([
      { label: 'Are you currently a US Citizen?', isRequired: true },
      { label: 'Which office?', isRequired: true, options: ['Tbilisi', 'Remote'] },
    ]);
  });

  it('has none for a posting the board no longer serves', async () => {
    serveVendor({
      'https://jobs.ashbyhq.com/api/non-user-graphql': { data: { jobPosting: null } },
    });
    expect(await fetchApplyQuestions(`https://jobs.ashbyhq.com/acme/${ID}`)).toBeUndefined();
  });
});

describe('Recruitee', () => {
  it('reads the offer’s open questions as text, without notices and uploads', async () => {
    const calls = serveVendor({
      'https://acme.recruitee.com/api/offers/frontend-dev': {
        offer: {
          open_questions: [
            {
              kind: 'infobox',
              required: false,
              body: '<p>Please do not use AI tools.</p>',
              open_question_options: [],
            },
            {
              kind: 'file',
              required: false,
              body: 'Upload a portfolio',
              open_question_options: [],
            },
            {
              kind: 'boolean',
              required: true,
              body: '<p>Do you live in <strong>Canada</strong>?</p>',
              open_question_options: [],
            },
            {
              kind: 'single_choice',
              required: false,
              body: 'Notice period',
              open_question_options: [{ body: '2 weeks' }, { body: '1 month' }],
            },
          ],
        },
      },
    });

    const questions = await fetchApplyQuestions('https://acme.recruitee.com/o/frontend-dev');

    expect(calls.map((c) => c.url)).toEqual(['https://acme.recruitee.com/api/offers/frontend-dev']);
    expect(questions).toEqual([
      { label: 'Do you live in Canada?', isRequired: true },
      { label: 'Notice period', isRequired: false, options: ['2 weeks', '1 month'] },
    ]);
  });
});

describe('Lever', () => {
  const ID = '720e532c-94d4-4fad-9fca-d93a6dc6b177';
  // The page HTML-escapes each card's JSON into a hidden input's value, as Lever serves it.
  const card = (fields: object[]) =>
    `<input type="hidden" value="${JSON.stringify({ text: 'Card', fields })
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')}" name="cards[c-${fields.length}][baseTemplate]">`;
  const applyPage = (cards: string[]) => `<html><body><form>
      <li class="application-question"><input type="text" name="name" required></li>
      <li class="application-question"><input type="email" name="email" required></li>
      <li class="application-question"><input type="text" name="location"></li>
      ${cards.join('')}
      <select name="surveysResponses[eeo][gender]"><option>Female</option></select>
    </form></body></html>`;

  it("reads the employer's cards from the apply page, not its contact fields, uploads or survey", async () => {
    const calls = serveVendor({
      [`https://jobs.lever.co/acme/${ID}/apply`]: applyPage([
        card([
          { type: 'file-upload', text: 'Cover letter', required: false, options: [] },
          {
            type: 'multiple-choice',
            text: 'Are you currently eligible to work in the United States?',
            required: true,
            options: [{ text: 'Yes' }, { text: 'No' }],
          },
        ]),
        card([
          {
            type: 'dropdown',
            text: 'Where are you currently based?',
            required: true,
            options: [{ text: 'Japan' }, { text: 'United States' }, { text: 'Other' }],
          },
          {
            type: 'textarea',
            text: '  Anything else\nyou would like us to know? ',
            required: false,
          },
          { type: 'text', text: 'Q & A "quoted"', required: false },
        ]),
      ]),
    });

    const questions = await fetchApplyQuestions(`https://jobs.lever.co/acme/${ID}?lever-source=x`);

    expect(calls.map((c) => c.url)).toEqual([`https://jobs.lever.co/acme/${ID}/apply`]);
    expect(questions).toEqual([
      { label: 'Are you currently eligible to work in the United States?', isRequired: true },
      {
        label: 'Where are you currently based?',
        isRequired: true,
        options: ['Japan', 'United States', 'Other'],
      },
      { label: 'Anything else you would like us to know?', isRequired: false },
      { label: 'Q & A "quoted"', isRequired: false },
    ]);
  });

  it('reads an EU posting on its own host, and has none for a page without cards', async () => {
    const calls = serveVendor({ [`https://jobs.eu.lever.co/acme/${ID}/apply`]: applyPage([]) });
    expect(await fetchApplyQuestions(`https://jobs.eu.lever.co/acme/${ID}`)).toBeUndefined();
    expect(calls.map((c) => c.url)).toEqual([`https://jobs.eu.lever.co/acme/${ID}/apply`]);
  });
});

describe('Workable', () => {
  const FORM = [
    {
      name: 'Personal information',
      fields: [
        { id: 'firstname', label: 'First name', required: true, type: 'text' },
        { id: 'address', label: 'Address', required: false, type: 'text' },
      ],
    },
    { name: 'Profile', fields: [{ id: 'resume', label: 'Resume', required: true, type: 'file' }] },
    {
      name: 'Details',
      fields: [
        { id: 'cover_letter', label: 'Cover letter', required: false, type: 'paragraph' },
        {
          id: 'QA_101',
          label: 'Are you located in Canada? We are only accepting applicants who live in Canada.',
          required: true,
          type: 'boolean',
        },
        { id: 'QA_102', label: 'Portfolio', required: false, type: 'file' },
        {
          id: 'CA_201',
          label: 'Will you now or in the future require sponsorship?',
          required: true,
          type: 'multiple',
          options: [
            { name: '1', value: 'Yes' },
            { name: '2', value: 'No' },
          ],
        },
        {
          id: 'CA_202',
          label: 'Notice period',
          required: false,
          type: 'dropdown',
          options: [
            { name: '3', value: 'Immediate' },
            { name: '4', value: '1 month' },
          ],
        },
        { id: 'gdpr', required: true, type: 'boolean', onlyTrueAllowed: true },
      ],
    },
    { accountMetadata: {} },
  ];
  const EXPECTED = [
    {
      label: 'Are you located in Canada? We are only accepting applicants who live in Canada.',
      isRequired: true,
    },
    { label: 'Will you now or in the future require sponsorship?', isRequired: true },
    { label: 'Notice period', isRequired: false, options: ['Immediate', '1 month'] },
  ];

  it("reads the board posting's form by its view id, keeping only QA_ and CA_ questions", async () => {
    const calls = serveVendor({ 'https://jobs.workable.com/api/v1/jobs/tAPcor/form': FORM });
    expect(
      await fetchApplyQuestions('https://jobs.workable.com/view/tAPcor/remote-senior-developer'),
    ).toEqual(EXPECTED);
    expect(calls.map((c) => c.url)).toEqual(['https://jobs.workable.com/api/v1/jobs/tAPcor/form']);
  });

  it("reads a careers page's form by its short code, with or without the account", async () => {
    const API = 'https://apply.workable.com/api/v1/jobs/24C3C6A37A/form';
    const calls = serveVendor({ [API]: FORM });
    expect(await fetchApplyQuestions('https://apply.workable.com/acme/j/24C3C6A37A/')).toEqual(
      EXPECTED,
    );
    expect(await fetchApplyQuestions('https://apply.workable.com/j/24C3C6A37A')).toEqual(EXPECTED);
    expect(calls.map((c) => c.url)).toEqual([API, API]);
  });
});

describe('Jobvite', () => {
  // The apply page is an Angular app whose fields arrive as one line of JSON in a script.
  const applyPage = (fields: object[]) => `<html><head><script>
        angular.module('preloadedData', []).constant('preloadedData', {
                applyFields: ${JSON.stringify(fields)},
                applyLinkUrl: '\${job.applyLinkUrl}',
                jobId: 'oAbc',
                ofccpFields: {"name":"Voluntary Self Identification","section":[]},
        });
    </script></head><body></body></html>`;
  const field = (fieldId: number, name: string, required: boolean, values: string[] = []) => ({
    fieldId,
    name,
    required,
    fieldType: values.length > 0 ? 'DropDown' : 'Text',
    ...(values.length > 0 && { values: values.map((v) => ({ key: v, value: v })) }),
  });

  it("reads the employer's fields from the page source, not Jobvite's own or its dividers", async () => {
    const calls = serveVendor({
      'https://jobs.jobvite.com/acme/job/oAbc/apply': applyPage([
        field(-1, 'First Name', true),
        field(-3, 'Email', true),
        field(-66, 'PreferredLocation', false, ['Springfield']),
        field(0, 'Divider', false),
        field(156045, 'Are you legally eligible to work in India?', true, ['Yes', 'No']),
        field(246261, 'Notice Period', true, ['Immediate', '2-Week Notice']),
      ]),
    });

    const questions = await fetchApplyQuestions('https://jobs.jobvite.com/acme/job/oAbc');

    expect(calls.map((c) => c.url)).toEqual(['https://jobs.jobvite.com/acme/job/oAbc/apply']);
    expect(questions).toEqual([
      { label: 'Are you legally eligible to work in India?', isRequired: true },
      { label: 'Notice Period', isRequired: true, options: ['Immediate', '2-Week Notice'] },
    ]);
  });

  it('has none for a closed posting whose page carries no fields', async () => {
    serveVendor({ 'https://jobs.jobvite.com/acme/job/oAbc/apply': '<html>Job not found</html>' });
    expect(await fetchApplyQuestions('https://jobs.jobvite.com/acme/job/oAbc')).toBeUndefined();
  });
});

describe('a posting no vendor here serves a form for', () => {
  it('asks nothing for another board, and gives up quietly on a vendor error', async () => {
    const calls = serveVendor({});
    // SmartRecruiters shows its screening questions only after the applicant's details are posted.
    expect(
      await fetchApplyQuestions('https://jobs.smartrecruiters.com/Acme/744000155366489-frontend'),
    ).toBeUndefined();
    expect(await fetchApplyQuestions('https://example.com/jobs/1')).toBeUndefined();
    expect(calls).toEqual([]);

    expect(
      await fetchApplyQuestions('https://job-boards.greenhouse.io/acme/jobs/404'),
    ).toBeUndefined();
    vi.stubGlobal('fetch', async () => {
      throw new Error('ECONNRESET');
    });
    expect(
      await fetchApplyQuestions('https://job-boards.greenhouse.io/acme/jobs/1'),
    ).toBeUndefined();
  });

  it('has none for a form with only standard fields', async () => {
    serveVendor({
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs/5?questions=true': {
        questions: [
          { label: 'Email', required: true, fields: [{ name: 'email', type: 'input_text' }] },
        ],
      },
    });
    expect(
      await fetchApplyQuestions('https://job-boards.greenhouse.io/acme/jobs/5'),
    ).toBeUndefined();
  });
});

describe('which URL is asked', () => {
  const GH = (host: string) => `https://${host}/acme/jobs/123`;
  const GH_API = 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?questions=true';
  const FORM = {
    questions: [
      {
        label: 'Are you based in Latin America?',
        required: true,
        fields: [{ name: 'question_1', type: 'multi_value_single_select', values: [] }],
      },
    ],
  };

  it("reads an EU board's posting through the same API", async () => {
    const calls = serveVendor({ [GH_API]: FORM });
    expect(await fetchApplyQuestions(GH('job-boards.eu.greenhouse.io'))).toHaveLength(1);
    expect(calls.map((c) => c.url)).toEqual([GH_API]);
  });

  it('reads a Recruitee posting under a language path', async () => {
    const calls = serveVendor({
      'https://acme.recruitee.com/api/offers/dev': {
        offer: {
          open_questions: [{ kind: 'boolean', required: true, body: 'Do you live in the EU?' }],
        },
      },
    });
    expect(await fetchApplyQuestions('https://acme.recruitee.com/l/cs/o/dev')).toEqual([
      { label: 'Do you live in the EU?', isRequired: true },
    ]);
    expect(calls.map((c) => c.url)).toEqual(['https://acme.recruitee.com/api/offers/dev']);
  });

  // A board that redirects to the employer's own site lands on a page no vendor reads.
  it('asks the landed URL first, then the listed one when the landed one names no posting', async () => {
    const calls = serveVendor({ [GH_API]: FORM });
    expect(
      await fetchApplyQuestions(
        'https://acme.recruitee.com/careers',
        GH('job-boards.greenhouse.io'),
      ),
    ).toHaveLength(1);
    expect(
      await fetchApplyQuestions(
        'https://jobs.ashbyhq.com/%E0%A4%A/6ef8d155-1242-4d3d-881c-cbb4a2030a5c',
        GH('boards.greenhouse.io'),
      ),
    ).toHaveLength(1);
    expect(calls.map((c) => c.url)).toEqual([GH_API, GH_API]);

    calls.length = 0;
    await fetchApplyQuestions(GH('job-boards.greenhouse.io'), 'https://acme.recruitee.com/o/dev');
    expect(calls.map((c) => c.url)).toEqual([GH_API]);
  });

  it('warns when the vendor fails, naming it, the posting and the request', async () => {
    serveVendor({});
    expect(await fetchApplyQuestions(GH('job-boards.greenhouse.io'))).toBeUndefined();
    expect(events).toEqual([
      {
        event: 'atsApplyFormFailed',
        level: 'warn',
        fields: {
          vendor: 'greenhouse',
          url: GH('job-boards.greenhouse.io'),
          form: GH_API,
          error: 'answered 404',
          ms: expect.any(Number),
        },
      },
    ]);
  });

  // A run's log is the only record of which forms were read, and of a vendor whose shape moved.
  it('logs every form it reads with its count of questions, none included', async () => {
    serveVendor({
      [GH_API]: FORM,
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs/5?questions=true': {
        questions: [
          { label: 'Email', required: true, fields: [{ name: 'email', type: 'input_text' }] },
        ],
      },
    });
    await fetchApplyQuestions(GH('job-boards.greenhouse.io'));
    await fetchApplyQuestions('https://job-boards.greenhouse.io/acme/jobs/5');
    expect(events.map((e) => [e.event, e.level, e.fields.form, e.fields.questions])).toEqual([
      ['atsApplyFormRead', 'debug', GH_API, 1],
      [
        'atsApplyFormRead',
        'debug',
        'https://boards-api.greenhouse.io/v1/boards/acme/jobs/5?questions=true',
        0,
      ],
    ]);
  });

  it('cuts a form to what the API stores, so a long consent text never costs the posting', async () => {
    serveVendor({
      [GH_API]: {
        questions: [
          {
            label: 'I authorize an investigative consumer report. '.repeat(70),
            required: true,
            fields: [{ name: 'question_1', type: 'multi_value_single_select', values: [] }],
          },
        ],
      },
    });
    const [consent] = (await fetchApplyQuestions(GH('job-boards.greenhouse.io')))!;
    expect(consent.label.length).toBeLessThanOrEqual(APPLY_FORM_LIMITS.labelChars);
  });
});
