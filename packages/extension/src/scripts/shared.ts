import type {
  GhostAssessment,
  JobFacts,
  JobStatus,
  PlacesRequest,
  PlaceVerdicts,
  Settings,
  SettingsView,
  SubmitResult,
} from '@postingwatch/api/contract';
import { DEFAULT_API_PORT, getLocalApiUrl } from '@postingwatch/core/api-address';

export const DEFAULT_API_URL = getLocalApiUrl('127.0.0.1', DEFAULT_API_PORT);

/** Content script → service worker: the posting open on the page. */
export interface JobMessage {
  type: 'job';
  facts: JobFacts;
  /** Its card's key, kept once the API takes it, so the list can flag the card's copies. */
  cardKey?: string;
}

/** Content script → service worker: which of the cards' keys the API took in the last days. */
export interface SentKeysMessage {
  type: 'sent-keys';
  keys: string[];
}

export type SentKeysReply = { ok: true; sent: string[] } | { ok: false };

/** `ok` means the page need not send this posting again, whatever the API said. */
export interface JobReply {
  ok: boolean;
  status?: SubmitResult['status'];
  /** What the page marks the posting with. */
  ghost?: GhostAssessment | null;
  /** The job the API matched these facts to: a check closes its tab only for the job it asked about. */
  id?: number | null;
  /** A known job's status after the API read these facts: `dropped` closes a check's tab. */
  jobStatus?: JobStatus | null;
}

/**
 * The dashboard's Check New, by message to the worker: the bridge asks whether its page is the
 * dashboard and relays each row's id; a content script asks whether its tab is a check's.
 */
export type CheckMessage =
  | { type: 'dashboard-hello' }
  | { type: 'check-job'; jobId: number }
  | { type: 'is-check-tab' };

/** Content script → service worker: how the API's city list reads the places the cards show. */
export interface PlacesMessage extends PlacesRequest {
  type: 'places';
}

/** Not ok while the API is down, or older than the question: the page asks again later. */
export type PlacesReply = { ok: true; verdicts: PlaceVerdicts[] } | { ok: false };

/** This browser session's tally and the last failure. */
export interface Stats {
  sent: number;
  queued: number;
  known: number;
  /** Sends the API answered with a likely ghost, known ones included. */
  ghost: number;
  lastError: string | null;
}

export const EMPTY_STATS: Stats = {
  sent: 0,
  queued: 0,
  known: 0,
  ghost: 0,
  lastError: null,
};

/** The session tally after one send the API answered. */
export function tallySend(
  stats: Stats,
  result: SubmitResult,
): Pick<Stats, 'sent' | 'queued' | 'known' | 'ghost'> {
  return {
    sent: stats.sent + 1,
    queued: stats.queued + (result.status === 'queued' ? 1 : 0),
    known: stats.known + (result.status === 'known' ? 1 : 0),
    ghost: stats.ghost + (result.ghost?.verdict === 'ghost' ? 1 : 0),
  };
}

export async function getApiUrl(): Promise<string> {
  const { apiUrl } = await chrome.storage.local.get('apiUrl');
  // Callers append `/api/...`; a saved trailing slash made `//api/...`, which the dashboard's catch-all answers with HTML.
  const saved = typeof apiUrl === 'string' ? apiUrl.trim().replace(/\/+$/, '') : '';
  return saved || DEFAULT_API_URL;
}

/** The classifier's settings a job card is covered by. */
export type CoverSettings = Pick<
  Settings,
  'workTypes' | 'excludedLocations' | 'allowedLocations' | 'blacklistedCompanies'
>;

export const NO_COVER_SETTINGS: CoverSettings = {
  workTypes: [],
  excludedLocations: [],
  allowedLocations: [],
  blacklistedCompanies: [],
};

/** The cover settings in the API's answer, or null when it lacks one. */
export function pickCoverSettings(view: Partial<SettingsView>): CoverSettings | null {
  const { workTypes, excludedLocations, allowedLocations, blacklistedCompanies } = view;
  if (
    !Array.isArray(workTypes) ||
    !Array.isArray(excludedLocations) ||
    !Array.isArray(allowedLocations) ||
    !Array.isArray(blacklistedCompanies)
  ) {
    return null;
  }
  return { workTypes, excludedLocations, allowedLocations, blacklistedCompanies };
}

/** As the service worker last read them from the API. */
export async function getCoverSettings(): Promise<CoverSettings> {
  const { coverSettings } = await chrome.storage.local.get('coverSettings');
  return { ...NO_COVER_SETTINGS, ...(coverSettings as Partial<CoverSettings> | undefined) };
}

/** Each posting the API took, by the URL it was sent under, and when: the cards' checkmarks. */
export type SentPostings = Record<string, number>;

export async function getSentPostings(): Promise<SentPostings> {
  const { sentPostings } = await chrome.storage.local.get('sentPostings');
  return { ...(sentPostings as SentPostings | undefined) };
}

export async function getStats(): Promise<Stats> {
  const { stats } = await chrome.storage.session.get('stats');
  return { ...EMPTY_STATS, ...(stats as Partial<Stats> | undefined) };
}
