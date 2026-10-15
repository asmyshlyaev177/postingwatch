/**
 * One posting on each vendor whose apply form the fetcher reads, each on a host naming the
 * vendor and its form where the vendor serves it, in the shapes the vendors answered with on
 * 2026-10-15: Greenhouse's boards-api, Ashby's GraphQL, Recruitee's offer API, Workable's form
 * API on both its hosts, and the page source of Lever's and Jobvite's /apply. Every form mixes
 * the employer's questions with the vendor's own fields, uploads and notices, which stay out.
 */

import type { Express, Request, Response } from 'express';
import type { ApplyQuestion } from '@postingwatch/core/apply-questions';
import { ASHBY_HOST } from './ashby.js';
import { description, jobPostingJsonLd, onHost, origin, page } from './html.js';
import type { Posting } from './html.js';

export interface FormPosting extends Posting {
  vendor: string;
  host: string;
  /** The posting's path on its host. */
  path: string;
  /** What the classifier should read, in the form's order. */
  questions: ApplyQuestion[];
}

const posting = (
  vendor: string,
  host: string,
  path: string,
  title: string,
  questions: ApplyQuestion[],
): FormPosting => ({
  vendor,
  host,
  path,
  title,
  questions,
  id: path,
  company: `Fernbank ${vendor}`,
});

const LEVER_ID = '4f1d2c3b-5a69-4e7d-8c0b-1a2b3c4d5e6f';
const LEVER_CLOSED_ID = '9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a';
const ASHBY_ID = '0c6a9e1d-3b57-4f28-9d4e-7a1b2c3d4e5f';

export const FORM_POSTINGS = {
  greenhouse: posting(
    'greenhouse',
    'job-boards.greenhouse.io.localhost',
    '/fernbank/jobs/4711001',
    'Senior Frontend Engineer, Ledger',
    [
      { label: 'Are you legally authorized to work in the United States?', isRequired: true },
      {
        label: 'Which time zone do you work in?',
        isRequired: false,
        options: ['Americas', 'Europe', 'Asia-Pacific'],
      },
    ],
  ),
  ashby: posting('ashby', ASHBY_HOST, `/fernbank/${ASHBY_ID}`, 'Frontend Engineer, Payouts', [
    { label: 'Do you currently reside in Canada?', isRequired: true },
    { label: 'Which office would you visit?', isRequired: false, options: ['Toronto', 'None'] },
  ]),
  recruitee: posting(
    'recruitee',
    'fernbank.recruitee.com.localhost',
    '/o/react-engineer-2026',
    'React Engineer, Booking Flow',
    [
      { label: 'Do you live in the European Union?', isRequired: true },
      { label: 'Notice period', isRequired: false, options: ['2 weeks', '1 month', '3 months'] },
    ],
  ),
  lever: posting(
    'lever',
    'jobs.lever.co.localhost',
    `/fernbank/${LEVER_ID}`,
    'Frontend Developer, Route Planner',
    [
      { label: 'Are you currently eligible to work in the United Kingdom?', isRequired: true },
      {
        label: 'Where are you currently based?',
        isRequired: true,
        options: ['United Kingdom', 'Ireland', 'Other'],
      },
    ],
  ),
  workableBoard: posting(
    'workable',
    'jobs.workable.com.localhost',
    '/view/fRnB4nk7Vw/frontend-engineer-at-fernbank',
    'Frontend Engineer, Claims Portal',
    [
      { label: 'Are you located in Australia?', isRequired: true },
      {
        label: 'Will you now or in the future require sponsorship?',
        isRequired: true,
      },
    ],
  ),
  workableCareers: posting(
    'workable',
    'apply.workable.com.localhost',
    '/fernbank/j/5C0DE1A2B3/',
    'TypeScript Engineer, Pricing',
    [
      { label: 'Do you hold the right to work in Germany?', isRequired: true },
      { label: 'Notice period', isRequired: false, options: ['Immediate', '1 month'] },
    ],
  ),
  jobvite: posting(
    'jobvite',
    'jobs.jobvite.com.localhost',
    '/fernbank/job/oF3rnb1k',
    'UI Engineer, Scheduling',
    [
      { label: 'Are you legally eligible to work in India?', isRequired: true },
      { label: 'Notice Period', isRequired: true, options: ['Immediate', '2-Week Notice'] },
    ],
  ),
};

/** On a vendor that served its form until the posting closed: /apply answers 404. */
export const CLOSED_FORM = posting(
  'lever',
  'jobs.lever.co.localhost',
  `/fernbank/${LEVER_CLOSED_ID}`,
  'Frontend Engineer, Archived Requisition',
  [],
);

const ALL = [...Object.values(FORM_POSTINGS), CLOSED_FORM];

const urlOf = (req: Request, p: FormPosting): string => {
  const url = new URL(p.path, origin(req));
  url.hostname = p.host;
  return url.href;
};

const postingPage = (p: FormPosting): string =>
  page(
    `${p.title} - ${p.company}`,
    `<main><h1>${p.title}</h1><p>${p.company} · Remote</p><p>${description(p)}</p></main>`,
    jobPostingJsonLd(p),
  );

/** `<label>` and `<input>` markup the vendor renders for its own fields. */
const standardInputs =
  '<label>Full name<input name="name" required></label>' +
  '<label>Email<input type="email" name="email" required></label>';

const LEVER_APPLY = `<form>${standardInputs}${[
  [
    { type: 'file-upload', text: 'Cover letter', required: false },
    {
      type: 'multiple-choice',
      text: 'Are you currently eligible to work in the United Kingdom?',
      required: true,
      options: [{ text: 'Yes' }, { text: 'No' }],
    },
  ],
  [
    {
      type: 'dropdown',
      text: 'Where are you currently based?',
      required: true,
      options: [{ text: 'United Kingdom' }, { text: 'Ireland' }, { text: 'Other' }],
    },
  ],
]
  .map(
    (fields, i) =>
      `<input type="hidden" value="${JSON.stringify({ text: `Card ${i}`, fields })
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')}" name="cards[card-${i}][baseTemplate]">`,
  )
  .join('')}<select name="surveysResponses[eeo][gender]"><option>Decline</option></select></form>`;

const JOBVITE_FIELDS = [
  { fieldId: -1, name: 'First Name', required: true, fieldType: 'Name' },
  { fieldId: -3, name: 'Email', required: true, fieldType: 'Email' },
  { fieldId: 0, name: 'Divider', required: false },
  {
    fieldId: 156045,
    name: 'Are you legally eligible to work in India?',
    required: true,
    fieldType: 'DropDown',
    values: [
      { key: 'Yes', value: 'Yes' },
      { key: 'No', value: 'No' },
    ],
  },
  {
    fieldId: 246261,
    name: 'Notice Period',
    required: true,
    fieldType: 'DropDown',
    values: [
      { key: 'Immediate', value: 'Immediate' },
      { key: '2-Week Notice', value: '2-Week Notice' },
    ],
  },
];

// The Angular app's own script, its fields one line of JSON among JS values.
const JOBVITE_APPLY = `<script>
        angular.module('preloadedData', []).constant('preloadedData', {
                applyFields: ${JSON.stringify(JOBVITE_FIELDS)},
                applyLinkUrl: '\${job.applyLinkUrl}',
                jobId: 'oF3rnb1k',
        });
    </script><div ng-app="apply"></div>`;

const GREENHOUSE_FORM = {
  questions: [
    { label: 'First Name', required: true, fields: [{ name: 'first_name', type: 'input_text' }] },
    { label: 'Resume/CV', required: true, fields: [{ name: 'resume', type: 'input_file' }] },
    {
      label: 'Are you legally authorized to work in the United States?',
      required: true,
      fields: [
        {
          name: 'question_1',
          type: 'multi_value_single_select',
          values: [
            { label: 'Yes', value: 1 },
            { label: 'No', value: 0 },
          ],
        },
      ],
    },
    {
      label: 'Which time zone do you work in?',
      required: false,
      fields: [
        {
          name: 'question_2',
          type: 'multi_value_single_select',
          values: ['Americas', 'Europe', 'Asia-Pacific'].map((label, value) => ({ label, value })),
        },
      ],
    },
  ],
  location_questions: [{ label: 'Location (City)', required: false, fields: [] }],
  compliance: [{ type: 'eeoc', questions: [{ label: 'Gender', required: false }] }],
};

const ashbyField = (title: string, path: string, isRequired: boolean, values: string[] = []) => ({
  isRequired,
  field: {
    title,
    path,
    type: values.length > 0 ? 'ValueSelect' : 'Boolean',
    selectableValues: values.map((label) => ({ label, value: label })),
  },
});

const ASHBY_FORM = {
  data: {
    jobPosting: {
      applicationForm: {
        sections: [
          {
            fieldEntries: [
              ashbyField('Email', '_systemfield_email', true),
              { isRequired: false, field: { title: 'Portfolio', path: 'f0', type: 'File' } },
              ashbyField('Do you currently reside in Canada?', 'f1', true),
              ashbyField('Which office would you visit?', 'f2', false, ['Toronto', 'None']),
            ],
          },
        ],
      },
    },
  },
};

const RECRUITEE_FORM = {
  offer: {
    open_questions: [
      { kind: 'infobox', required: false, body: '<p>We read every application.</p>' },
      { kind: 'file', required: false, body: 'Upload a portfolio' },
      { kind: 'boolean', required: true, body: '<p>Do you live in the <b>European Union</b>?</p>' },
      {
        kind: 'single_choice',
        required: false,
        body: 'Notice period',
        open_question_options: ['2 weeks', '1 month', '3 months'].map((body) => ({ body })),
      },
    ],
  },
};

const workableForm = (questions: object[]) => [
  {
    name: 'Personal information',
    fields: [
      { id: 'firstname', label: 'First name', required: true, type: 'text' },
      { id: 'email', label: 'Email', required: true, type: 'email' },
    ],
  },
  { name: 'Profile', fields: [{ id: 'resume', label: 'Resume', required: true, type: 'file' }] },
  { name: 'Details', fields: questions },
  { accountMetadata: {} },
];

const WORKABLE_BOARD_FORM = workableForm([
  { id: 'QA_101', label: 'Are you located in Australia?', required: true, type: 'boolean' },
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
]);

const WORKABLE_CAREERS_FORM = workableForm([
  {
    id: 'QA_301',
    label: 'Do you hold the right to work in Germany?',
    required: true,
    type: 'boolean',
  },
  {
    id: 'CA_401',
    label: 'Notice period',
    required: false,
    type: 'dropdown',
    options: [
      { name: '5', value: 'Immediate' },
      { name: '6', value: '1 month' },
    ],
  },
  { id: 'gdpr', required: true, type: 'boolean', onlyTrueAllowed: true },
]);

/** Each form request the fixture answered, as `<host> <method> <path>`. */
export const formRequests: string[] = [];

export function resetApplyFormScenario(): void {
  formRequests.length = 0;
}

/** Answers a form on its vendor's host, recording that it was asked; a string is page source. */
function serveForm(
  app: Express,
  route: { host: string; method?: 'get' | 'post'; path: string },
  answer: (req: Request, body: string) => unknown,
): void {
  app[route.method ?? 'get'](
    route.path,
    onHost(route.host, (req, res) => {
      formRequests.push(`${req.hostname} ${req.method} ${req.path}`);
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        const form = answer(req, body);
        if (form === null) return void res.status(404).end('Not Found');
        if (typeof form === 'string') return void res.type('html').end(page('Apply', form));
        res.json(form);
      });
    }),
  );
}

export function registerApplyForms(app: Express): void {
  const list = (postings: FormPosting[]) => (req: Request, res: Response) => {
    const items = postings.map((p) => `<li><a href="${urlOf(req, p)}">${p.title}</a></li>`);
    res.type('html').end(page('Fernbank jobs', `<ul>${items.join('')}</ul>`));
  };
  app.get('/apply-forms/jobs', list(Object.values(FORM_POSTINGS)));
  app.get('/apply-forms/closed', list([CLOSED_FORM]));

  for (const p of ALL) {
    // Express routes `/fernbank/j/5C0DE1A2B3/` with or without its trailing slash.
    app.get(
      p.path,
      onHost(p.host, (_req, res) => void res.type('html').end(postingPage(p))),
    );
  }

  const { recruitee, lever, workableBoard, workableCareers, jobvite } = FORM_POSTINGS;
  const forms: Array<[{ host: string; path: string }, unknown]> = [
    [
      { host: 'boards-api.greenhouse.io.localhost', path: '/v1/boards/fernbank/jobs/4711001' },
      GREENHOUSE_FORM,
    ],
    [{ host: recruitee.host, path: '/api/offers/react-engineer-2026' }, RECRUITEE_FORM],
    [{ host: lever.host, path: `${lever.path}/apply` }, LEVER_APPLY],
    [{ host: workableBoard.host, path: '/api/v1/jobs/fRnB4nk7Vw/form' }, WORKABLE_BOARD_FORM],
    [{ host: workableCareers.host, path: '/api/v1/jobs/5C0DE1A2B3/form' }, WORKABLE_CAREERS_FORM],
    [{ host: jobvite.host, path: `${jobvite.path}/apply` }, JOBVITE_APPLY],
    [{ host: CLOSED_FORM.host, path: `${CLOSED_FORM.path}/apply` }, null],
  ];
  for (const [route, form] of forms) serveForm(app, route, () => form);

  // Every Ashby posting the suite serves asks here, and one this scenario does not list is closed.
  serveForm(
    app,
    { host: ASHBY_HOST, method: 'post', path: '/api/non-user-graphql' },
    (_req, body) => {
      const { variables } = JSON.parse(body || '{}') as { variables?: { jobPostingId?: string } };
      return variables?.jobPostingId === ASHBY_ID ? ASHBY_FORM : { data: { jobPosting: null } };
    },
  );
}
