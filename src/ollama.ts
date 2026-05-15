import { Ollama } from 'ollama';
import { jsonrepair } from 'jsonrepair';
import { config } from './config.js';
import { debugLog } from './debug.js';

const ollama = new Ollama({ host: config.ollama.url });

export interface JobClassification {
  isJob: boolean;
}

export interface JobRelevance {
  isRelevant: boolean;
}

export interface JobEligibility {
  requiresUsEligibility: boolean;
}

let _ollamaLock: Promise<void> = Promise.resolve();

async function ollamaChat(systemPrompt: string, userContent: string): Promise<string> {
  // Enqueue BEFORE awaiting so concurrent callers queue up rather than all
  // resuming on the same already-resolved promise.
  let release!: () => void;
  const prev = _ollamaLock;
  _ollamaLock = new Promise<void>((r) => (release = r));
  await prev;
  try {
    return await ollamaChatUnlocked(systemPrompt, userContent);
  } finally {
    release();
  }
}

async function ollamaChatUnlocked(systemPrompt: string, userContent: string): Promise<string> {
  const timeoutMs = config.ollama.timeoutMs;
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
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
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
        }),
        timeout,
      ]);
      return response.message.content.trim();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < maxAttempts) {
        console.warn(`[ollama] attempt ${attempt}/${maxAttempts} failed (${msg}), retrying…`);
      } else {
        throw err;
      }
    } finally {
      clearTimeout(timer!);
    }
  }
  throw new Error('unreachable');
}

export async function classifyJobPage(
  url: string,
  pageText: string,
): Promise<JobClassification | null> {
  const min = config.minKeywordsForAutoJob;
  if (min > 0) {
    const lc = pageText.toLowerCase();
    const hits = config.keywords.filter((k) => lc.includes(k.toLowerCase())).length;
    debugLog(`\n=== KEYWORD SHORTCUT ===\n for job ${pageText}`);
    if (hits >= min) {
      console.log(`[ollama] Keyword shortcut (${hits} keywords matched) — skipping LLM`);
      return { isJob: true };
    }
  }

  const truncated = pageText.slice(0, config.ollama.maxPageChars);
  const userContent = `URL: ${url}\n\n${truncated}`;
  console.log(
    `[ollama] classifyJobPage: sending ${truncated.length} chars to ${config.ollama.model}`,
  );
  debugLog(
    `\n=== LLM INPUT classifyJobPage ===\n[SYSTEM]\n${config.jobPrompt}\n[USER]\n${userContent}\n`,
  );

  try {
    const raw = await ollamaChat(config.jobPrompt, userContent);
    debugLog(`=== LLM OUTPUT classifyJobPage ===\n${raw}\n`);
    const parsed = JSON.parse(jsonrepair(raw)) as Record<string, unknown>;
    const isJob = parsed['isJob'] === true || String(parsed['isJob']).toLowerCase() === 'true';
    return { isJob };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unable to load model|model not found|no such file|pull model/i.test(msg)) {
      throw new Error(`[ollama] Fatal: ${msg}`, { cause: err });
    }
    console.error(`[ollama] classifyJobPage failed (${msg})`);
    return null;
  }
}

export async function classifyJobEligibility(
  url: string,
  pageText: string,
): Promise<JobEligibility | null> {
  const truncated = pageText.slice(0, config.ollama.maxPageChars);
  const userContent = `URL: ${url}\n\n${truncated}`;
  console.log(
    `[ollama] classifyJobEligibility: sending ${truncated.length} chars to ${config.ollama.model}`,
  );
  debugLog(
    `\n=== LLM INPUT classifyJobEligibility ===\n[SYSTEM]\n${config.eligibilityPrompt}\n[USER]\n${userContent}\n`,
  );

  try {
    const raw = await ollamaChat(config.eligibilityPrompt, userContent);
    debugLog(`=== LLM OUTPUT classifyJobEligibility ===\n${raw} ${url}\n`);
    const parsed = JSON.parse(jsonrepair(raw)) as Record<string, unknown>;
    const requiresUsEligibility =
      parsed['requiresUsEligibility'] === true ||
      String(parsed['requiresUsEligibility']).toLowerCase() === 'true';
    return { requiresUsEligibility };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unable to load model|model not found|no such file|pull model/i.test(msg)) {
      throw new Error(`[ollama] Fatal: ${msg}`, { cause: err });
    }
    console.error(`[ollama] classifyJobEligibility failed (${msg})`);
    debugLog(`[ollama] classifyJobEligibility failed (${msg})`);
    return null;
  }
}

export async function classifyJobRelevance(
  url: string,
  pageText: string,
): Promise<JobRelevance | null> {
  const systemPrompt = config.relevancePrompt;
  const truncated = pageText.slice(0, config.ollama.maxPageChars);
  const userContent = `URL: ${url}\n\n${truncated}`;
  console.log(
    `[ollama] classifyJobRelevance: sending ${truncated.length} chars to ${config.ollama.model}`,
  );
  debugLog(
    `\n=== LLM INPUT classifyJobRelevance ===\n[SYSTEM]\n${systemPrompt}\n[USER]\n${userContent}\n`,
  );

  try {
    const raw = await ollamaChat(systemPrompt, userContent);
    debugLog(`=== LLM OUTPUT classifyJobRelevance ===\n${raw} ${url} \n`);
    const parsed = JSON.parse(jsonrepair(raw)) as Record<string, unknown>;
    const isRelevant =
      parsed['isRelevant'] === true || String(parsed['isRelevant']).toLowerCase() === 'true';
    return { isRelevant };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unable to load model|model not found|no such file|pull model/i.test(msg)) {
      throw new Error(`[ollama] Fatal: ${msg}`, { cause: err });
    }
    console.error(`[ollama] classifyJobRelevance failed (${msg})`);
    debugLog(`[ollama] classifyJobRelevance failed (${msg})`);
    return null;
  }
}
