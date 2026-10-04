/**
 * Thin chat wrapper for the bench scripts: one OpenRouter call at a pinned
 * temperature, which production leaves to the provider.
 */

// Greedy unless EVAL_TEMPERATURE says otherwise: sampled, one prompt+model spanned 79.2%–95.8%
// across runs, noise larger than most prompt deltas being measured.
const TEMPERATURE = Number(process.env.EVAL_TEMPERATURE ?? 0);

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

export async function llmChat(opts: {
  model: string;
  systemPrompt: string;
  userContent: string;
  temperature?: number;
  /** Ask the provider for strict JSON. Default true; free-form prose needs false. */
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
  // Some reasoning models (z-ai/glm-4.7) answer in `reasoning` and leave `content` null;
  // reading only `content` scores each as a capability failure, which it isn't.
  const msg = data.choices?.[0]?.message;
  return (msg?.content || msg?.reasoning || '').trim();
}
