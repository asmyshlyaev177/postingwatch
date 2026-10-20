// Imports only job-site-lines.ts, which imports nothing: settings-schema.ts and the dashboard bundle it.
import { isSkippedSiteLine, quoteLine } from './job-site-lines.js';

/** One line of AREAS: the label the model answers with, and what belongs under it. */
export interface Area {
  label: string;
  definition: string;
}

/** Where a posting lands when it fits no area; the prompt lists it after the user's. */
export const OTHER_AREA = 'other';

/** A frontend search, which the merged bench and the e2e stand-ins were written against. */
export const DEFAULT_RELEVANT_AREAS = ['frontend', 'fullstack'];

/** Seeded into settings.jsonc as AREAS; tried top to bottom, so the order is the priority. */
// Wanted areas sit above backend and own the mixed roles at its edge: a dropped posting is never seen.
export const DEFAULT_AREAS = `// What the model sorts a posting into, one line each as "label: what belongs to it".
// Tried in this order: the first that fits wins, and a posting fitting none is "other".
// RELEVANT_AREAS names the labels you want. A line starting with // is a note.
aitraining: the deliverable is labels or ratings for training AI
frontend: browser UI in React, Next.js, Vue, Svelte or similar, or the title says Frontend, Front-End or UI Engineer; an Angular-only role is other
fullstack: browser UI and a server side together, features owned end to end: a Node.js, TypeScript, Deno or Bun server, or a server in another language when the UI is at least half the work
backend: server side only, or the title says Backend or Server-Side; also a role that calls itself backend-heavy, or whose Java, Kotlin, Scala, Python, Go, C#, .NET, Ruby, PHP, Rust or Elixir server is most of the work with the browser UI a smaller part
mobile: React Native, iOS, Android, Flutter
cms: WordPress, Drupal, Shopify
devops: DevOps, SRE, Platform or Cloud Engineer, or a week spent provisioning and operating AWS, GCP or Azure, CI/CD, containers and IaC rather than writing application features
data: Data, ML or AI Engineer, Data Scientist
design: Product Designer, UX/UI Designer
management: Manager, Director, Head of, VP
qa: QA, SDET or Test Engineer, including systems or kernel test roles`;

/** How a label is compared, so the model may echo it in any case or spacing. */
export function normalizeAreaLabel(raw: unknown): string {
  return String(raw ?? '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

// The prompt lists labels between | and quotes, and the env list splits on commas.
const LABEL_RE = /^[\p{L}\p{N}][\p{L}\p{N} _+#&./-]*$/u;

/** Whether a normalised label is one the prompt can carry. */
export const isAreaLabel = (label: string): boolean => LABEL_RE.test(label);

interface AreaLine {
  /** Counted from 1, as an editor counts. */
  number: number;
  text: string;
  area: Area | null;
}

function readAreaLine(line: string, index: number): AreaLine {
  const text = line.trim();
  const colon = text.indexOf(':');
  const label = normalizeAreaLabel(colon < 0 ? '' : text.slice(0, colon));
  const definition = colon < 0 ? '' : text.slice(colon + 1).trim();
  const area = label && definition ? { label, definition } : null;
  return { number: index + 1, text, area };
}

const getAreaLines = (text: string): AreaLine[] =>
  text.split('\n').flatMap((line, i) => (isSkippedSiteLine(line) ? [] : [readAreaLine(line, i)]));

/** The areas in file order; a line that is not `label: definition` is left out. */
export function parseAreaLines(text: string): Area[] {
  return getAreaLines(text).flatMap((line) => (line.area ? [line.area] : []));
}

function getLineProblem(line: AreaLine, seen: Set<string>): string | null {
  if (!line.area) return 'needs `label: what belongs to it`';
  const { label } = line.area;
  if (!LABEL_RE.test(label))
    return 'has a label the prompt cannot carry (letters, digits, spaces, _+#&./-)';
  if (label === OTHER_AREA) return `names ${OTHER_AREA}, which is kept for what fits no area`;
  if (seen.has(label)) return 'repeats a label';
  seen.add(label);
  return null;
}

/** What a save must refuse, one message per bad line, numbered as the editor shows them. */
export function getAreaLineProblems(text: string): { number: number; message: string }[] {
  const seen = new Set<string>();
  return getAreaLines(text).flatMap((line) => {
    const problem = getLineProblem(line, seen);
    if (!problem) return [];
    return [
      { number: line.number, message: `line ${line.number} ${problem}: ${quoteLine(line.text)}` },
    ];
  });
}
