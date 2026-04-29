import { Ollama } from 'ollama';
import { config } from './config.js';
import { debugLog } from './debug.js';
import type { Entry } from './types.js';

const ollama = new Ollama({ host: config.ollama.url });

const SYSTEM_PROMPT = `Extract job listings from the page and return JSON: {"entries": [...]}
Each entry needs: "id" (unique string), "title", "url" (from the provided links — never invent).
Omit entries with no matching link. Return {"entries": []} if none found.`;

function buildKeywordSection(): string {
  if (config.keywords.length === 0) return '';
  return `Keywords (title must match at least one): ${config.keywords.join(', ')}`;
}

/** Extract an array from whatever shape the model returns. */
function unwrapArray(parsed: unknown): Record<string, unknown>[] {
  if (Array.isArray(parsed)) return parsed as Record<string, unknown>[];

  if (parsed !== null && typeof parsed === 'object') {
    // Find the first array-valued key (entries, jobs, results, listings, data, …)
    for (const val of Object.values(parsed as Record<string, unknown>)) {
      if (Array.isArray(val)) return val as Record<string, unknown>[];
    }
  }
  return [];
}

export async function extractEntries(
  pageText: string,
  siteInstructions: string,
  pageLinks: string[] = [],
): Promise<Entry[]> {
  const keywordSection = buildKeywordSection();
  const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
  const ageSection = config.maxAgeDays
    ? `Today is ${today}. Only include entries posted within the last ${config.maxAgeDays} days.`
    : '';

  const linksSection = pageLinks.length > 0
    ? `Links (pick "url" from these only):\n${pageLinks.join('\n')}`
    : '';

  const truncated = pageText.slice(0, config.ollama.maxPageChars);
  if (truncated.length < pageText.length) {
    console.log(`[ollama] Page text truncated: ${pageText.length} → ${truncated.length} chars`);
  }
  console.log(`[ollama] Sending ${truncated.length} chars of page text to ${config.ollama.model}`);

  const userMessage = [
    siteInstructions,
    keywordSection,
    ageSection,
    linksSection,
    '---',
    truncated,
  ].filter(Boolean).join('\n');

  debugLog(`\n=== LLM INPUT (${config.ollama.model}) ===\n[SYSTEM]\n${SYSTEM_PROMPT}\n[USER]\n${userMessage}\n`);

  const response = await ollama.chat({
    model: config.ollama.model,
    format: 'json',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userMessage },
    ],
  });

  const raw = response.message.content.trim();
  console.log('[ollama] Raw response (first 400 chars):', raw.slice(0, 400));
  debugLog(`=== LLM OUTPUT ===\n${raw}\n`);

  try {
    const parsed: unknown = JSON.parse(raw);
    const items = unwrapArray(parsed);

    if (items.length === 0 && !Array.isArray(parsed)) {
      console.warn('[ollama] Could not find an array in response — keys:', Object.keys(parsed as object));
    }

    return items
      .filter((e) => typeof e['id'] === 'string' && e['id'].length > 0)
      .map((e) => e as Entry);
  } catch (err) {
    console.error('[ollama] Failed to parse JSON:', err);
    console.error('[ollama] Full raw response:', raw.slice(0, 1000));
    return [];
  }
}

