import { Ollama } from 'ollama';
import { config } from './config.js';
import type { Entry } from './types.js';

const ollama = new Ollama({ host: config.ollama.url });

const SYSTEM_PROMPT = `You are a web data extraction assistant.
The user will give you:
1. Site-specific instructions describing what entries to look for.
2. A keyword filter — entries must match at least one keyword.
3. The visible text content of the page.

Your job is to extract a JSON array of matching entries.
Each entry MUST have a unique "id" field (string) for de-duplication.
If an entry's detail URL is available, include it in a "url" field.
Return ONLY a valid JSON array — no prose, no markdown fences, no explanation.
If no matching entries are found return an empty array: []`;

function buildKeywordSection(): string {
  if (config.keywords.length === 0) return '';
  const list = config.keywords.map((k) => `- ${k}`).join('\n');
  return `## Keyword filter\n\nOnly include entries that match at least one of:\n${list}`;
}

/**
 * Ask Ollama to parse `pageText` according to `siteInstructions` + global
 * keywords and return a list of structured entries.
 */
export async function extractEntries(
  pageText: string,
  siteInstructions: string,
): Promise<Entry[]> {
  const keywordSection = buildKeywordSection();

  const userMessage = [
    '## Site-specific instructions',
    '',
    siteInstructions,
    '',
    keywordSection,
    '',
    '## Page content',
    '',
    pageText,
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const response = await ollama.chat({
    model: config.ollama.model,
    format: 'json',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userMessage },
    ],
  });

  const raw = response.message.content.trim();

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      console.warn('[ollama] Expected array, got:', typeof parsed);
      return [];
    }
    return (parsed as Record<string, unknown>[])
      .filter((e) => typeof e['id'] === 'string' && e['id'].length > 0)
      .map((e) => e as Entry);
  } catch (err) {
    console.error('[ollama] Failed to parse response as JSON:', err);
    console.error('[ollama] Raw response:', raw.slice(0, 500));
    return [];
  }
}

/**
 * Ask Ollama to extract the full job description from a detail page's text.
 * Returns a plain-text description or null if nothing useful was found.
 */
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
