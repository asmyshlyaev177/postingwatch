/** One question from a posting's apply form, as the employer wrote it. */
export interface ApplyQuestion {
  label: string;
  isRequired: boolean;
  /** A pick-list's choices; absent for free text and plain yes/no. */
  options?: string[];
}

/** What one stored form may hold: the API refuses more, and a refusal would lose the posting,
 *  so the fetcher cuts a form to these first. The sizes they rest on are in CLAUDE.md. */
export const APPLY_FORM_LIMITS = {
  questions: 25,
  labelChars: 2000,
  options: 500,
  optionChars: 300,
} as const;

const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** A form cut to APPLY_FORM_LIMITS, every question it can hold kept. */
export function clampApplyForm(questions: readonly ApplyQuestion[]): ApplyQuestion[] {
  return questions.slice(0, APPLY_FORM_LIMITS.questions).map((q) => ({
    ...q,
    label: cut(q.label, APPLY_FORM_LIMITS.labelChars),
    ...(q.options && {
      options: q.options
        .slice(0, APPLY_FORM_LIMITS.options)
        .map((o) => cut(o, APPLY_FORM_LIMITS.optionChars)),
    }),
  }));
}

// Past this a list is a country or state picker, and its ends say what it spans; a
// shorter one is shown whole, since a list of hiring countries is the restriction itself.
const MAX_OPTIONS_CHARS = 500;
const OPTIONS_SHOWN_EACH_END = 3;
const MAX_LABEL_CHARS = 400;
// Keeps a long form from crowding the posting out of LLM_MAX_PAGE_CHARS.
const MAX_BLOCK_CHARS = 2500;

const HEADER = 'APPLY FORM QUESTIONS (the employer’s application form; * = required):';

/** A pick-list as shown: whole, or its ends around "…" when it is a long picker. */
export function shownOptions(options: readonly string[]): string[] {
  // Hiding a single option saves nothing.
  const isShort =
    options.join(' | ').length <= MAX_OPTIONS_CHARS ||
    options.length <= 2 * OPTIONS_SHOWN_EACH_END + 1;
  if (isShort) return [...options];
  return [
    ...options.slice(0, OPTIONS_SHOWN_EACH_END),
    '…',
    ...options.slice(-OPTIONS_SHOWN_EACH_END),
  ];
}

function formatOptions(options: readonly string[] | undefined): string {
  if (!options?.length) return '';
  const shown = shownOptions(options);
  const count = shown.length < options.length ? ` (${options.length} options)` : '';
  // A few long answers ("I have 3-5 years of…") can outgrow a whole country picker.
  return ` [${cut(shown.join(' | '), MAX_OPTIONS_CHARS)}]${count}`;
}

function formatQuestion(q: ApplyQuestion): string {
  const label = cut(q.label.replace(/\s+/g, ' ').trim(), MAX_LABEL_CHARS);
  return `- ${q.isRequired ? '* ' : ''}${label}${formatOptions(q.options)}`;
}

/** The model's input: the form's questions ahead of the posting, so the length cap trims the posting. */
export function withApplyQuestions(text: string, questions?: readonly ApplyQuestion[]): string {
  if (!questions?.length) return text;
  const lines = [HEADER];
  let length = HEADER.length;
  let omitted = 0;
  // Room for the omission line is kept, so the block never exceeds the cap.
  const room = MAX_BLOCK_CHARS - `\n- … ${questions.length} more questions`.length;
  for (const q of questions) {
    const line = formatQuestion(q);
    // Skipped, not stopped at: a short question after a long one may be the one saying where.
    if (length + 1 + line.length > room) {
      omitted++;
      continue;
    }
    lines.push(line);
    length += 1 + line.length;
  }
  if (omitted > 0) lines.push(`- … ${omitted} more questions`);
  return `${lines.join('\n')}\n\nPOSTING:\n${text}`;
}
