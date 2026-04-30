import { Ollama } from 'ollama';
import { jsonrepair } from 'jsonrepair';
import { config } from './config.js';
import { debugLog } from './debug.js';

const ollama = new Ollama({ host: config.ollama.url });

export interface JobClassification {
  isJob: boolean;
}

const SYSTEM_PROMPT = `You are given a URL and page text.
Is this page a single specific job posting? (not a job list, not a homepage, not a login page)
Return ONLY: {"isJob": true} or {"isJob": false}`;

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

    return { isJob };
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
