import { Ollama } from 'ollama';
import { jsonrepair } from 'jsonrepair';
import { config } from './config.js';
import { debugLog } from './debug.js';

const ollama = new Ollama({ host: config.ollama.url });

export interface JobClassification {
  isJob: boolean;
  posted?: string;
}

const SYSTEM_PROMPT = `You are given a URL and page text. Answer two questions:
1. Is this page a single job posting? (not a list, not a homepage, not a login page)
2. When was the job posted?

Return ONLY a JSON object with exactly these fields:
{ "isJob": true or false, "posted": "date string, e.g. '2 days ago' or '2024-04-01', or null if unknown" }`;

export async function classifyJobPage(
  url: string,
  pageText: string,
): Promise<JobClassification | null> {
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
    const isJob = parsed['isJob'] === true || String(parsed['isJob']).toLowerCase() === 'true';
    const posted = typeof parsed['posted'] === 'string' ? parsed['posted'] : undefined;

    return { isJob, posted: posted || undefined };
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
