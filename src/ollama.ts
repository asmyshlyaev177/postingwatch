import { Ollama } from 'ollama';
import { jsonrepair } from 'jsonrepair';
import { config } from './config.js';
import { debugLog } from './debug.js';

const ollama = new Ollama({ host: config.ollama.url });

const JOB_EXAMPLE = {
  id: '98765',
  title: 'Senior Frontend Engineer',
  company: 'Acme Corp',
  location: 'Remote',
  posted: '2 days ago',
};

const SYSTEM_PROMPT =
  `Return JSON with exactly these fields: ${Object.keys(JOB_EXAMPLE).join(', ')}.\n` +
  `Example: ${JSON.stringify(JOB_EXAMPLE)}\n` +
  `No other fields. Use null for unknown values. Return {} if not a job page.`;

type JobFields = typeof JOB_EXAMPLE;
const JOB_KEYS = Object.keys(JOB_EXAMPLE) as (keyof JobFields)[];

export async function classifyJobPage(pageText: string): Promise<Partial<JobFields> | null> {
  const truncated = pageText.slice(0, config.ollama.maxPageChars);
  console.log(`[ollama] Sending ${truncated.length} chars to ${config.ollama.model}`);

  debugLog(
    `\n=== LLM INPUT (${config.ollama.model}) ===\n[SYSTEM]\n${SYSTEM_PROMPT}\n[USER]\n${truncated}\n`,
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
          { role: 'user', content: truncated },
        ],
      }),
      timeout,
    ]);

    const raw = response.message.content.trim();
    debugLog(`=== LLM OUTPUT ===\n${raw}\n`);

    const parsed = JSON.parse(jsonrepair(raw)) as Record<string, unknown>;

    // Pick only the known fields
    const result = {} as Record<string, unknown>;
    for (const key of JOB_KEYS) {
      if (parsed[key] != null) result[key] = parsed[key];
    }

    return result as Partial<JobFields>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Fatal model errors — no point retrying subsequent pages
    if (/unable to load model|model not found|no such file|pull model/i.test(msg)) {
      throw new Error(`[ollama] Fatal: ${msg}`, { cause: err });
    }
    console.error(`[ollama] Failed to classify page (${msg})`);
    return null;
  } finally {
    clearTimeout(timer!);
  }
}
