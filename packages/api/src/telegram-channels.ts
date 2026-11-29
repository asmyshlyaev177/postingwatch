/**
 * Telegram channel discovery for the settings form, run in the background. One API process, so the
 * run's state lives in memory; the channels it scored are kept in the data folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { listedChannels } from '@postingwatch/core/telegram-channels';
import { storedDiscovery } from './contract.js';
import type { StoredDiscovery, TelegramChannels, TelegramDiscovery } from './contract.js';

const RESULTS_FILE = 'telegram-channels.json';

let discovery: TelegramDiscovery = { state: 'idle' };

const resultsPath = () => path.join(config.dataDir, RESULTS_FILE);
const describeError = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// No file is no run yet; one this version cannot read is replaced by the next run.
function readStored(): StoredDiscovery | null {
  if (!fs.existsSync(resultsPath())) return null;
  const parsed = storedDiscovery.safeParse(parseJson(fs.readFileSync(resultsPath(), 'utf8')));
  return parsed.success ? parsed.data : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function writeStored(stored: StoredDiscovery): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const temp = `${resultsPath()}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(stored, null, 2)}\n`);
  fs.renameSync(temp, resultsPath());
}

/** The run's state and the channels the last run scored, best first; the dashboard joins them
 *  to the job sites it is editing. */
export function readTelegramChannels(): TelegramChannels {
  const stored = readStored();
  return {
    discovery,
    discoveredAt: stored?.discoveredAt ?? null,
    channels: stored?.channels ?? [],
  };
}

async function runDiscovery(startedAt: number): Promise<void> {
  try {
    // Loaded on first use, as the container's code is: most runs of the API never discover.
    const { discoverChannels } = await import('@postingwatch/fetcher/telegram-discovery');
    const channels = await discoverChannels({
      rules: {
        keywords: config.keywords,
        minKeywords: config.minKeywords,
        allowedLanguages: config.allowedLanguages,
      },
      titles: config.googleSearchKeywords,
      watched: listedChannels(config.jobSites).map((l) => l.channel),
      onProgress: (progress) => {
        discovery = { state: 'running', startedAt, progress };
      },
    });
    writeStored({ discoveredAt: Date.now(), channels });
    discovery = { state: 'idle' };
    log(`[telegram] discovery scored ${channels.length} channels`);
  } catch (err) {
    discovery = { state: 'failed', error: describeError(err) };
    log(`[telegram] discovery failed: ${discovery.error}`, 'error');
  }
}

export function startTelegramDiscovery(): { ok: true } | { ok: false; error: string } {
  if (discovery.state === 'running') return { ok: false, error: 'A discovery is already running.' };
  const startedAt = Date.now();
  // Set before the first await, so the answer to the press already reads as running.
  discovery = { state: 'running', startedAt, progress: null };
  void runDiscovery(startedAt);
  return { ok: true };
}
