import { generatePath } from 'react-router';

/** The pages, named once so a link and its route cannot drift apart. */
export const JOBS_PATH = '/';
export const SETTINGS_PATH = '/settings';
export const JOB_PATH = '/jobs/:id';
export const SETUP_PATH = '/setup';
/** Starts the container, then replaces itself with its view; the header's Browser link opens it. */
export const BROWSER_START_PATH = '/browser';

/** The wizard's steps: the model and its key, then the search. */
export const SETUP_STEPS = ['model', 'search'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export const setupPath = (step: SetupStep): string =>
  step === SETUP_STEPS[0] ? SETUP_PATH : `${SETUP_PATH}?step=${step}`;

/** The step a ?step= value names, or the first: the URL can hold anything. */
export function setupStepOf(param: string | null): SetupStep {
  return SETUP_STEPS.find((step) => step === param) ?? SETUP_STEPS[0];
}

export const jobPath = (id: number): string => generatePath(JOB_PATH, { id: String(id) });

/** The settings tabs in order; the first is the one a bare /settings opens. */
export const SETTINGS_TABS = [
  'main',
  'filtering',
  'ai',
  'notifications',
  'sites',
  'advanced',
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const settingsPath = (tab: SettingsTab): string =>
  tab === SETTINGS_TABS[0] ? SETTINGS_PATH : `${SETTINGS_PATH}?tab=${tab}`;

/** The tab a ?tab= value names, or the first: the URL can hold anything. */
export function settingsTabOf(param: string | null): SettingsTab {
  return SETTINGS_TABS.find((tab) => tab === param) ?? SETTINGS_TABS[0];
}

/** The job a path names, or null: the URL can hold anything, and only a row id is one. */
export function jobIdOf(param: string | undefined): number | null {
  if (!param || !/^[1-9]\d*$/.test(param)) return null;
  const id = Number(param);
  return Number.isSafeInteger(id) ? id : null;
}

/** Carried by every link that opens a job over the list: how many steps back the list is. */
type ListState = { fromList: true; steps: number };

export const FROM_LIST: ListState = { fromList: true, steps: 1 };

/** Steps back to the list, or null for a page the list did not open. */
export function stepsToList(state: unknown): number | null {
  if (typeof state !== 'object' || state === null || !('fromList' in state)) return null;
  if (state.fromList !== true) return null;
  // A state written before the count is one step, as every such link was.
  const steps = 'steps' in state ? state.steps : 1;
  return typeof steps === 'number' && Number.isSafeInteger(steps) && steps > 0 ? steps : 1;
}

/** The state for a link from one job's page to another: one step further from the list. */
export function oneStepFurther(state: unknown): ListState | undefined {
  const steps = stepsToList(state);
  return steps === null ? undefined : { fromList: true, steps: steps + 1 };
}
