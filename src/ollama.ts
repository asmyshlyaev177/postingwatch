import { Ollama } from 'ollama';
import { config } from './config.js';
import type { Entry } from './types.js';

const ollama = new Ollama({ host: config.ollama.url });

const SYSTEM_PROMPT = `You are a web data extraction assistant.
The user will give you:
1. Site-specific instructions describing what entries to look for.
2. A keyword filter — entries must match at least one keyword.
3. The visible text content of the page.

Your job is to extract matching entries and return them as a JSON object with a single key "entries" whose value is an array.
Each entry MUST have a unique "id" field (string) for de-duplication.
If an entry's detail URL is available, include it in a "url" field — copy it exactly from the page content, never invent or fabricate URLs.
If no matching entries are found return: {"entries": []}

Example response format:
{"entries": [{"id": "123", "title": "Senior React Engineer", "company": "Acme", "url": "https://..."}]}`;

function buildKeywordSection(): string {
  if (config.keywords.length === 0) return '';
  const list = config.keywords.map((k) => `- ${k}`).join('\n');
  return `## Keyword filter\n\nOnly include entries that match at least one of:\n${list}`;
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

  const linksSection = pageLinks.length > 0
    ? `## Page links (use these for the "url" field — do not invent URLs)\n\n${pageLinks.join('\n')}`
    : '';

  const userMessage = [
    '## Site-specific instructions',
    '',
    siteInstructions,
    '',
    keywordSection,
    '',
    linksSection,
    '',
    '## Page content',
    '',
    pageText,
  ].filter(Boolean).join('\n');

  console.log(`[ollama] Sending ${pageText.length} chars of page text to ${config.ollama.model}`);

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

export async function extractDetailDescription(pageText: string): Promise<string | null> {
  const response = await ollama.chat({
    model: config.ollama.model,
    messages: [
      {
        role: 'system',
        content:
          'Extract the full job description from the following page text. ' +
          'Return only the description text, no JSON, no extra commentary.',
      },
      { role: 'user', content: pageText.slice(0, 30_000) },
    ],
  });

  const text = response.message.content.trim();
  return text.length > 20 ? text : null;
}
