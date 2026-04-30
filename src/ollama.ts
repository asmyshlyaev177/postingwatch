import { Ollama } from 'ollama';
import { jsonrepair } from 'jsonrepair';
import { config } from './config.js';
import { debugLog } from './debug.js';

const ollama = new Ollama({ host: config.ollama.url });

const JOB_FIELDS = ['title', 'company', 'location', 'posted'] as const;
export type JobFields = { [K in (typeof JOB_FIELDS)[number]]: string };

const SYSTEM_PROMPT = `You will be given a URL and page text from a job posting. Extract the following fields and return ONLY a JSON object:
- title: exact job title as written on the page
- company: exact company name as written on the page
- location: city/country or "Remote"
- posted: when posted, e.g. "2 days ago" or "2024-04-01"

Use null for any field you cannot find. Prefer extracting partial data over returning {}.
Only return {} if the page is clearly not a job posting (e.g. a search results list, homepage, or login page).
Return ONLY the JSON object, no explanation.`;

export async function classifyJobPage(
  url: string,
  pageText: string,
): Promise<Partial<JobFields> | null> {
  const truncated = pageText.slice(0, config.ollama.maxPageChars);
  const userContent = `URL: ${url}\n\n${truncated}`;
  console.log(`[ollama] Sending ${truncated.length} chars to ${config.ollama.model}`);

  debugLog(
    `\n=== LLM INPUT (${config.ollama.model}) ===\n[SYSTEM]\n${SYSTEM_PROMPT}\n[USER]\n${userContent}\n`,
  );

  const timeoutMs = config.ollama.timeoutMs;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Ollama timeout after ${timeoutMs}ms`)), timeoutMs);
  });

  try {
    const response = await Promise.race([
      ollama.chat({
        model: config.ollama.model,
        format: 'json',
        options: { num_ctx: config.ollama.numCtx },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
      }),
      timeout,
    ]);

    const raw = response.message.content.trim();
    debugLog(`=== LLM OUTPUT ===\n${raw}\n`);

    const parsed = JSON.parse(jsonrepair(raw)) as Record<string, unknown>;

    const result = {} as Record<string, unknown>;
    for (const key of JOB_FIELDS) {
      if (parsed[key] != null) result[key] = parsed[key];
    }

    return result as Partial<JobFields>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unable to load model|model not found|no such file|pull model/i.test(msg)) {
      throw new Error(`[ollama] Fatal: ${msg}`, { cause: err });
    }
    console.error(`[ollama] Failed to classify page (${msg})`);
    return null;
  } finally {
    clearTimeout(timer!);
  }
}
