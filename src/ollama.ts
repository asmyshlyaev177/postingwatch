import { Ollama } from 'ollama';
import { jsonrepair } from 'jsonrepair';
import { config } from './config.js';
import { debugLog } from './debug.js';

const ollama = new Ollama({ host: config.ollama.url });

export interface JobClassification {
  isJob: boolean;
}

export interface BotBypassAction {
  action: 'click' | 'none' | 'unknown';
  x?: number;
  y?: number;
  description: string;
}

const BOT_BYPASS_PROMPT = `You are looking at a screenshot of a bot detection challenge (Cloudflare, hCaptcha, reCAPTCHA, or similar).
Find the element to click (checkbox, button, etc.) to pass the challenge.
The user message states the screenshot pixel dimensions.
Return ONLY valid JSON, one of:
{"action":"click","x":250,"y":380,"description":"Cloudflare checkbox"}
{"action":"none","description":"no challenge visible, page looks normal"}
{"action":"unknown","description":"reason you cannot determine the click target"}
Use pixel coordinates from top-left (0,0). Be precise.`;

const SYSTEM_PROMPT = `You are given a URL and page text.
Is this page a single specific job posting? (not a job list, not a homepage, not a login page)
Return ONLY: {"isJob": true} or {"isJob": false}`;

export async function analyzeBotChallenge(
  screenshotBase64: string,
  viewportWidth: number,
  viewportHeight: number,
): Promise<BotBypassAction | null> {
  const model = config.ollama.visionModel;
  console.log(`[ollama] Analyzing bot challenge screenshot with ${model}`);

  try {
    const response = await ollama.chat({
      model,
      format: 'json',
      messages: [
        { role: 'system', content: BOT_BYPASS_PROMPT },
        {
          role: 'user',
          content: `Screenshot dimensions: ${viewportWidth}x${viewportHeight} pixels. What should I click?`,
          images: [screenshotBase64],
        },
      ],
    });

    const raw = response.message.content.trim();
    debugLog(`=== BOT BYPASS LLM OUTPUT ===\n${raw}\n`);

    const parsed = JSON.parse(jsonrepair(raw)) as Record<string, unknown>;
    return {
      action: (['click', 'none', 'unknown'].includes(String(parsed['action']))
        ? parsed['action']
        : 'unknown') as BotBypassAction['action'],
      x: typeof parsed['x'] === 'number' ? parsed['x'] : undefined,
      y: typeof parsed['y'] === 'number' ? parsed['y'] : undefined,
      description: String(parsed['description'] ?? ''),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[ollama] Bot challenge analysis failed: ${msg}`);
    return null;
  }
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
