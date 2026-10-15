import { useState } from 'react';
import { shownOptions } from '@postingwatch/core/apply-questions';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import Markdown from 'react-markdown';
import { Link, useLocation, useNavigate } from 'react-router';
import type { GhostAssessment, JobDetail } from '../api';
import { checkGhost } from '../api';
import { jobKey, useJob } from '../hooks/useJobs';
import { DATE_FONT, DATE_TIME, formatPosted } from '../lib/dates';
import { isLikelyGhost } from '../list';
import { JOBS_PATH, jobPath, oneStepFurther, stepsToList } from '../routes';
import { describeSignal, GhostChip, StatusBadge } from '../components/JobStatus';
import { Button } from '../components/ui/button';

dayjs.extend(relativeTime);

type GhostJob = NonNullable<GhostAssessment['signals'][number]['jobs']>[number];

/** The markdown tree as far as headings go: every node has a type, a heading its depth. */
type MarkdownNode = { type: string; depth?: number; children?: MarkdownNode[] };

const headingsIn = (node: MarkdownNode): MarkdownNode[] =>
  node.type === 'heading' ? [node] : (node.children ?? []).flatMap(headingsIn);

/** Under the page's own h2, the levels a posting uses become h3, h4 and on, in order: none
 *  skips a level (Lighthouse's heading-order), and its `#` is no larger than the page. */
const nestHeadings = () => (tree: MarkdownNode) => {
  const headings = headingsIn(tree);
  const levels = [...new Set(headings.map((h) => h.depth ?? 1))].sort((a, b) => a - b);
  for (const heading of headings) {
    heading.depth = Math.min(3 + levels.indexOf(heading.depth ?? 1), 6);
  }
};

const VERDICT_LABEL: Record<GhostAssessment['verdict'], string> = {
  ghost: 'likely ghost',
  clear: 'no signs',
  unknown: 'too little to tell',
};

/** One job: the row the list shows, then the text it was submitted with. */
export function JobPage({ id }: { id: number }) {
  const { data: job, error, isPending } = useJob(id);
  const title = job ? (job.title ?? job.url) : `Job ${id}`;
  return (
    // Over the list, not instead of it: App.tsx keeps the list mounted underneath.
    <div className="absolute inset-0 z-20 flex flex-col bg-background">
      <header className="flex shrink-0 items-center gap-4 border-b border-border px-6 py-3">
        <BackToList />
        {/* A one-line copy of the heading below: it names the job while the description scrolls. */}
        <p className="min-w-0 truncate text-sm font-semibold text-foreground">{title}</p>
      </header>
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-5 px-6 py-5">
          <section className="space-y-2">
            <h1 className="break-words text-2xl font-semibold leading-tight text-foreground">
              {title}
            </h1>
            {job && <JobSummary job={job} />}
          </section>
          {isPending && <p className="py-8 text-center text-muted-foreground">Loading…</p>}
          {error && <p className="text-xs text-destructive">{error.message}</p>}
          {job === null && (
            <p className="py-8 text-center text-muted-foreground">
              Job {id} is no longer on record: it merged into another posting or aged out.
            </p>
          )}
          {job && <JobDetails job={job} />}
        </div>
      </main>
    </div>
  );
}

/** Back to the list as it was left, under the same tab and search. */
function BackToList() {
  const { search, state } = useLocation();
  const navigate = useNavigate();
  const label = (
    <>
      <ArrowLeft className="mr-1 h-3.5 w-3.5" aria-hidden />
      Back to list
    </>
  );
  // Back through history, not a push: a pushed list would leave this page next in
  // history, and the phone's back gesture would open it again.
  const steps = stepsToList(state);
  if (steps !== null) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => void navigate(-steps)}>
        {label}
      </Button>
    );
  }
  return (
    <Button variant="outline" size="sm" asChild>
      <Link to={{ pathname: JOBS_PATH, search }}>{label}</Link>
    </Button>
  );
}

/** Under the title: who posted it, where it stands, and the posting itself. */
function JobSummary({ job }: { job: JobDetail }) {
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {[job.company, job.site].filter(Boolean).join(' · ')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge job={job} />
        {isLikelyGhost(job) && <GhostChip ghost={job.ghost} />}
      </div>
      <ExternalUrl url={job.url} />
    </>
  );
}

/** One model call per press; the answer lands on the job's ghost signals, so the fact above shows it. */
function AskModelButton({ job }: { job: JobDetail }) {
  const client = useQueryClient();
  const ask = useMutation({
    mutationFn: () => checkGhost(job.id),
    onSuccess: (ghost) => client.setQueryData<JobDetail>(jobKey(job.id), { ...job, ghost }),
  });
  return (
    <div className="space-y-1">
      <Button type="button" size="sm" onClick={() => ask.mutate()} disabled={ask.isPending}>
        {ask.isPending ? 'Checking…' : 'Check with AI'}
      </Button>
      {ask.isError && <p className="break-words text-destructive">{ask.error.message}</p>}
    </div>
  );
}

function JobDetails({ job }: { job: JobDetail }) {
  const { facts, ghost } = job;
  const aliases = job.urls.filter((u) => u !== job.url);
  return (
    <>
      {/* What a reader checks first, read at a glance; the rest of the record follows. */}
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <KeyFact label="Posted">
          {job.posted && <span className={DATE_FONT}>{formatPosted(job.posted)}</span>}
        </KeyFact>
        <KeyFact label="Location">{facts.location}</KeyFact>
        <KeyFact label="Seen">
          <Time ms={job.createdAt} />
        </KeyFact>
      </dl>

      <dl className="space-y-1.5 text-xs">
        <Fact label="Work type">{facts.workTypes?.join(' or ')}</Fact>
        <Fact label="Hires in">{job.locations?.join(', ')}</Fact>
        <Fact label="Classified">
          {job.classifiedAt !== null && <Time ms={job.classifiedAt} />}
        </Fact>
        <Fact label="Ghost check" action={<AskModelButton job={job} />}>
          {ghost && (
            <>
              {VERDICT_LABEL[ghost.verdict]}
              {ghost.signals.length > 0 && (
                <ul className="mt-0.5 list-inside list-disc text-muted-foreground">
                  {ghost.signals.map((s) => (
                    <li key={s.id}>
                      {s.jobs ? (
                        <>
                          {s.id}:
                          <JobLinks jobs={s.jobs} />
                        </>
                      ) : (
                        describeSignal(s)
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Fact>
        <Fact label="Also at">
          {aliases.length > 0 && (
            <ul>
              {aliases.map((url) => (
                <li key={url}>
                  <ExternalUrl url={url} />
                </li>
              ))}
            </ul>
          )}
        </Fact>
      </dl>

      {facts.applyQuestions && facts.applyQuestions.length > 0 && (
        <ApplyQuestions questions={facts.applyQuestions} />
      )}

      {/* Markdown, from the fetcher or the extension. react-markdown shows raw HTML in it as
          text and blanks a javascript: link, so scraped markup never renders. */}
      {facts.description && (
        <section className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Description
          </h2>
          {/* prose styles h1 to h4 only, and preflight leaves a deeper one as body text. */}
          <div className="prose prose-sm prose-slate max-w-none break-words prose-headings:font-semibold">
            <Markdown remarkPlugins={[nestHeadings]}>{facts.description}</Markdown>
          </div>
        </section>
      )}
    </>
  );
}

type ApplyQuestion = NonNullable<JobDetail['facts']['applyQuestions']>[number];

/** The vendor's apply form, which often says who may apply when the posting does not. */
function ApplyQuestions({ questions }: { questions: ApplyQuestion[] }) {
  return (
    <section className="space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Apply questions
      </h2>
      <ul className="space-y-1.5 text-sm">
        {questions.map((q, i) => (
          // A form can ask the same question twice, so the label alone is no key.
          <li key={`${i}:${q.label}`} className="break-words">
            {q.label}
            {q.isRequired && <span className="ml-2 text-xs text-muted-foreground">Required</span>}
            {q.options && (
              <div className="text-xs text-muted-foreground">{optionsText(q.options)}</div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A pick-list on one line; a long picker by its ends and size, as the model reads it. */
function optionsText(options: string[]): string {
  const shown = shownOptions(options);
  const count = shown.length < options.length ? ` (${options.length} options)` : '';
  return `${shown.join(' · ')}${count}`;
}

/** Three lines at most: a longer list shows two, and a button for the rest. */
const JOB_LINK_LINES = 3;

/** Jobs a signal names, each opening over the list like the job did, one step further. */
function JobLinks({ jobs }: { jobs: GhostJob[] }) {
  const [isOpen, setIsOpen] = useState(false);
  const { search, state } = useLocation();
  const isLong = jobs.length > JOB_LINK_LINES;
  const shown = isLong && !isOpen ? jobs.slice(0, JOB_LINK_LINES - 1) : jobs;
  // py-1: a 24px line, the smallest touch target WCAG 2.2 asks of links stacked this close.
  return (
    <ul className="pl-4">
      {shown.map((job) => (
        <li key={job.id}>
          <Link
            to={{ pathname: jobPath(job.id), search }}
            state={oneStepFurther(state)}
            className="block truncate py-1 text-primary hover:underline"
          >
            #{job.id} {job.title}
          </Link>
        </li>
      ))}
      {isLong && (
        <li>
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => setIsOpen(!isOpen)}
            className="py-1 font-medium text-foreground hover:underline"
          >
            {isOpen ? 'Show fewer' : `Show all ${jobs.length}`}
          </button>
        </li>
      )}
    </ul>
  );
}

type FactProps = {
  label: string;
  /** Under the label: the one thing a reader can do about the fact. */
  action?: React.ReactNode;
  children: React.ReactNode;
};

const hasValue = (children: React.ReactNode) =>
  children !== null && children !== undefined && children !== false && children !== '';

/** One labelled line, left out when the job has nothing for it. */
function Fact({ label, action, children }: FactProps) {
  if (!hasValue(children) && !action) return null;
  return (
    <div className="flex gap-3">
      <dt className="w-28 shrink-0 text-muted-foreground">
        <span>{label}</span>
        {action && <div className="mt-1.5">{action}</div>}
      </dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** A fact read at a glance: the label over the value, left out when the job has nothing for it. */
function KeyFact({ label, children }: FactProps) {
  if (!hasValue(children)) return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm">{children}</dd>
    </div>
  );
}

function ExternalUrl({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="break-all text-xs text-primary hover:underline"
    >
      {url}
      <ExternalLink className="ml-1 inline h-3 w-3" aria-hidden />
    </a>
  );
}

function Time({ ms }: { ms: number }) {
  const at = dayjs(ms);
  return (
    <>
      <time dateTime={at.toISOString()} className={DATE_FONT}>
        {at.format(DATE_TIME)}
      </time>{' '}
      · {at.fromNow()}
    </>
  );
}
