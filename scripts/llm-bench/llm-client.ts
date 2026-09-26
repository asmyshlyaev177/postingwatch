/**
 * Thin chat wrapper for the bench scripts, talking to Ollama or to OpenRouter —
 * which is what lets the merged bench measure the paid route on the same
 * fixtures and scorers as the local ones.
 *
 * The provider is passed in, never inferred from the model id: Ollama tags are
 * namespaced too (`hf.co/user/repo`), so a slash proves nothing. eval-harness.ts
 * owns that resolution.
 */
import { Ollama } from 'ollama';

export const llmUrl = process.env.OLLAMA_URL ?? 'http://localhost:11434';

const _ollama = new Ollama({ host: llmUrl });

// Greedy by default. Ollama's own 0.8 makes these evals stochastic: on the
// eligibility fixture one prompt+model spanned 79.2%–95.8% across runs, and
// occasionally produced a false positive that drops a valid worldwide job. That
// noise is larger than most prompt deltas being measured. EVAL_TEMPERATURE
// overrides it for studying sampling deliberately.
const TEMPERATURE = Number(process.env.EVAL_TEMPERATURE ?? 0);

/** Where a bench sends its requests. */
export type LlmProvider = 'ollama' | 'openrouter';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

async function openrouterChat(opts: {
  model: string;
  systemPrompt: string;
  userContent: string;
  temperature?: number;
  json?: boolean;
  timeoutMs?: number;
}): Promise<string> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error(`OPENROUTER_API_KEY is required to bench ${opts.model}`);
  const res = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: opts.model,
      messages: [
        { role: 'system', content: opts.systemPrompt },
        { role: 'user', content: opts.userContent },
      ],
      ...(opts.json === false ? {} : { response_format: { type: 'json_object' } }),
      temperature: opts.temperature ?? TEMPERATURE,
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 180_000),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as {
    choices?: { message?: { content?: string | null; reasoning?: string | null } }[];
    error?: { message?: string };
  };
  if (data.error) throw new Error(`OpenRouter: ${data.error.message ?? 'provider error'}`);
  // Some reasoning models (z-ai/glm-4.7) return the whole answer in `reasoning`
  // and leave `content` null. Reading only `content` scores every one of those
  // as an unparseable non-answer, which reads as a capability failure and isn't.
  const msg = data.choices?.[0]?.message;
  return (msg?.content || msg?.reasoning || '').trim();
}

export async function llmChat(opts: {
  provider: LlmProvider;
  model: string;
  numCtx: number;
  systemPrompt: string;
  userContent: string;
  temperature?: number;
  /** Ask the provider for strict JSON. Default true; free-form prose needs false. */
  json?: boolean;
  timeoutMs?: number;
}): Promise<string> {
  if (opts.provider === 'openrouter') return openrouterChat(opts);
  const response = await _ollama.chat({
    model: opts.model,
    format: opts.json === false ? undefined : 'json',
    options: { num_ctx: opts.numCtx, temperature: opts.temperature ?? TEMPERATURE },
    messages: [
      { role: 'system', content: opts.systemPrompt },
      { role: 'user', content: opts.userContent },
    ],
  });
  return response.message.content.trim();
}
