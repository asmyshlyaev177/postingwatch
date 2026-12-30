import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { shownOptions } from '@postingwatch/core/apply-questions';
import { GHOST_SIGNAL_LABELS } from '@postingwatch/core/drop-labels';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import Markdown from 'react-markdown';
import { Link, useLocation, useNavigate } from 'react-router';
import type { GhostAssessment, JobDetail, SettingsListEdit } from '../api';
import { checkGhost } from '../api';
import { jobKey, useJob } from '../hooks/useJobs';
import { useMarkRead } from '../hooks/useReadIds';
import { useEditSettingsList } from '../hooks/useSettings';
import { DATE_FONT, DATE_TIME, formatPosted } from '../lib/dates';
import { handoffPayloadOf, postingfitTailorUrl, type HandoffPayload } from '../lib/handoff';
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
  useMarkRead(id);
  const title = job ? (job.title ?? job.url) : `Job ${id}`;
  return (
    // Over the list, not instead of it: App.tsx keeps the list mounted underneath.
    <div className="absolute inset-0 z-20 flex flex-col bg-background">
      {/* Outside the scrolling main: the title, status and the ways out stay while the description scrolls. */}
      <header className="shrink-0 border-b border-border px-6 py-3">
        <div className="mx-auto w-full max-w-3xl space-y-2">
          <div className="flex items-center gap-4">
            <BackToList />
            <h1 className="min-w-0 break-words text-lg font-semibold leading-tight text-foreground">
              {title}
            </h1>
          </div>
          {job && <JobSummary job={job} />}
        </div>
      </header>
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-5 px-6 py-5">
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

/** Under the title: where it stands, and the tailoring link. */
function JobSummary({ job }: { job: JobDetail }) {
  const payload = handoffPayloadOf(job);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <StatusBadge job={job} />
      {isLikelyGhost(job) && <GhostChip ghost={job.ghost} />}
      {payload && <TailorLink payload={payload} />}
    </div>
  );
}

/** The posting handed to PostingFit in the link's fragment, which never reaches a server. */
function TailorLink({ payload }: { payload: HandoffPayload }) {
  // A query because the encoding is async; keyed on the payload, so a job refetched with new facts gets a fresh link.
  const { data: href } = useQuery({
    queryKey: ['postingfit-url', payload],
    queryFn: () => postingfitTailorUrl(payload),
    // The link is pure in its key; the client refetches on focus 'always', which re-encoded 64 KB on every return from PostingFit.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  if (!href) return null;
  return (
    <Button size="sm" asChild>
      <a href={href} target="_blank" rel="noreferrer">
        Tailor Resume in PostingFit
        <ExternalLink className="ml-1 inline h-3 w-3" aria-hidden />
      </a>
    </Button>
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
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => ask.mutate()}
        disabled={ask.isPending}
      >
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
      {/* The posting first, then what a reader checks at a glance; the rest of the record follows. */}
      <ExternalUrl url={job.url} isLead />
      <BlockableFacts job={job} />
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <KeyFact label="Posted">
          {job.posted && <span className={DATE_FONT}>{formatPosted(job.posted)}</span>}
        </KeyFact>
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
                          {GHOST_SIGNAL_LABELS[s.id]}:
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
        <Fact label="Found on">{getFoundOn(job)}</Fact>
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

/** The board the job was found on, when the posting itself lives elsewhere (a Google result). */
function getFoundOn(job: JobDetail): string | null {
  const board = job.site.toLowerCase().replace(/^www\./, '');
  return board === job.blocks.website?.entry ? null : job.site;
}

type BlockReading = NonNullable<JobDetail['blocks']['company']>;
type PlaceReading = JobDetail['blocks']['places'][number];
type ListKey = SettingsListEdit['key'];

/** What a press sends: the entry when free, every entry that blocks it when blocked. */
const getEdit = (key: ListKey, reading: BlockReading): SettingsListEdit =>
  reading.blockedBy.length > 0
    ? { key, add: [], remove: reading.blockedBy }
    : { key, add: [reading.entry], remove: [] };

/** Company, website and location, each beside the settings list that can drop jobs like it. */
function BlockableFacts({ job }: { job: JobDetail }) {
  const { company, website, places } = job.blocks;
  return (
    <dl className="space-y-2">
      {company && <BlockRow label="Company" listKey="blacklistedCompanies" reading={company} />}
      {website && <BlockRow label="Website" listKey="blacklistedUrls" reading={website} />}
      <LocationRow location={job.facts.location} places={places} />
    </dl>
  );
}

type BlockFactProps = { label: string; children: React.ReactNode; error: Error | null };

/** A label, its value and controls, and the reason a save from this row failed. */
function BlockFact({ label, children, error }: BlockFactProps) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <dt className="w-20 shrink-0 text-xs uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {children}
        {error && (
          <p role="alert" className="basis-full break-words text-xs text-destructive">
            {error.message}
          </p>
        )}
      </dd>
    </div>
  );
}

// Half-transparent pink, solid on hover; dark text in both states, as white on pink-500 is 3.5:1.
const BLOCK_FILL =
  'border border-pink-500/60 bg-pink-500/50 text-foreground hover:bg-pink-500 hover:text-foreground';
// A long name wraps inside its button rather than running past the row on a phone.
const WRAPPING = 'h-auto min-h-7 whitespace-normal py-1 text-left';

/** The visible text: Unblock names the entries it removes when they are not the value shown. */
function getBlockText(reading: BlockReading): string {
  const { entry, blockedBy } = reading;
  if (blockedBy.length === 0) return 'Block';
  const isEntryAlone = blockedBy.length === 1 && blockedBy[0] === entry;
  return isEntryAlone ? 'Unblock' : `Unblock ${blockedBy.join(', ')}`;
}

/** Names the row and its value, so a screen reader's list of buttons is not three "Block"s. */
function getBlockName(text: string, label: string, entry: string): string {
  const fact = `${label.toLowerCase()} ${entry}`;
  return text === 'Block' || text === 'Unblock' ? `${text} ${fact}` : `${text} (${fact})`;
}

type BlockRowProps = { label: string; listKey: ListKey; reading: BlockReading };

/** One list edit on the server; the job keeps its status until a fetch drops it. */
function BlockRow({ label, listKey, reading }: BlockRowProps) {
  const edit = useEditSettingsList();
  const isBlocked = reading.blockedBy.length > 0;
  const text = getBlockText(reading);
  return (
    <BlockFact label={label} error={edit.error}>
      <span className="min-w-0 break-words">{reading.entry}</span>
      <Button
        type="button"
        variant={isBlocked ? 'default' : 'outline'}
        size="sm"
        className={isBlocked ? WRAPPING : `${BLOCK_FILL} ${WRAPPING}`}
        aria-label={getBlockName(text, label, reading.entry)}
        disabled={edit.isPending}
        onClick={() => edit.mutate(getEdit(listKey, reading))}
      >
        {edit.isPending ? 'Saving…' : text}
      </Button>
    </BlockFact>
  );
}

/** Three chips at most before the rest fold into one. */
const SHOWN_PLACES = 3;

type LocationRowProps = { location: string | undefined; places: PlaceReading[] };

/** The board's text when no chip repeats it, then a chip per place a reader can block. */
function LocationRow({ location, places }: LocationRowProps) {
  const edit = useEditSettingsList();
  const isTextShown = location !== undefined && !places.some((p) => p.text === location);
  if (!isTextShown && places.length === 0) return null;
  return (
    <BlockFact label="Location" error={edit.error}>
      {isTextShown && <span className="min-w-0 break-words">{location}</span>}
      {places.length > 0 && (
        <PlaceChips
          places={places}
          isPending={edit.isPending}
          onToggle={(place) => edit.mutate(getEdit('excludedLocations', place))}
        />
      )}
    </BlockFact>
  );
}

type PlaceChipsProps = {
  places: PlaceReading[];
  isPending: boolean;
  onToggle: (place: PlaceReading) => void;
};

function PlaceChips({ places, isPending, onToggle }: PlaceChipsProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const firstHidden = useRef<HTMLButtonElement>(null);
  const isFolded = places.length > SHOWN_PLACES && !isExpanded;
  const shown = isFolded ? places.slice(0, SHOWN_PLACES) : places;
  const hidden = places.slice(SHOWN_PLACES);
  // The fold button goes once pressed, so focus moves to the first place it revealed.
  const expand = () => {
    flushSync(() => setIsExpanded(true));
    firstHidden.current?.focus();
  };
  return (
    <ul className="flex flex-wrap gap-1.5">
      {shown.map((place, i) => (
        <li key={place.entry}>
          <PlaceChip
            ref={i === SHOWN_PLACES ? firstHidden : undefined}
            place={place}
            isDisabled={isPending}
            onToggle={onToggle}
          />
        </li>
      ))}
      {isFolded && (
        <li>
          <MorePlaces hidden={hidden} onExpand={expand} />
        </li>
      )}
    </ul>
  );
}

/** The places past the first three: named in its tooltip, shown in full on a press. */
function MorePlaces({ hidden, onExpand }: { hidden: PlaceReading[]; onExpand: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={false}
      title={hidden.map((p) => p.text).join(', ')}
      onClick={onExpand}
      className={`${CHIP} border-border bg-background text-foreground hover:bg-muted`}
    >
      +{hidden.length} more
    </button>
  );
}

const CHIP =
  'rounded-full border px-2.5 py-1 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';
const CHIP_BLOCKED = 'border-primary bg-primary text-primary-foreground hover:bg-primary/90';

type PlaceChipProps = {
  ref?: React.Ref<HTMLButtonElement>;
  place: PlaceReading;
  isDisabled: boolean;
  onToggle: (place: PlaceReading) => void;
};

/** A toggle: its name stays "Block <place>" and `aria-pressed` says whether it is blocked. */
function PlaceChip({ ref, place, isDisabled, onToggle }: PlaceChipProps) {
  const isBlocked = place.blockedBy.length > 0;
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={isBlocked}
      aria-label={`Block ${place.text}`}
      title={isBlocked ? `Unblock ${place.text}` : `Block ${place.text}`}
      disabled={isDisabled}
      onClick={() => onToggle(place)}
      className={`${CHIP} ${isBlocked ? CHIP_BLOCKED : BLOCK_FILL}`}
    >
      {place.text}
    </button>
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

type ExternalUrlProps = {
  url: string;
  /** The posting's own address: a full-width row, tall enough to hit on a phone. */
  isLead?: boolean;
};

function ExternalUrl({ url, isLead = false }: ExternalUrlProps) {
  // py-2 at text-sm makes the lead a 36px target; -mx-2 widens it past the text without moving it.
  const size = isLead
    ? 'block -mx-2 rounded-md px-2 py-2 text-sm hover:bg-muted'
    : 'inline-block py-1 text-xs';
  return (
    <a href={url} target="_blank" rel="noreferrer" className={`${size} break-all text-primary`}>
      <span className="hover:underline">{url}</span>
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
