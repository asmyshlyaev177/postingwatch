// No imports: the dashboard bundles this file, and core's config would pull Node into the page.

/** Paid models tried on the merged prompt, best first (Alex, 2026-09-28); the benches that
 *  placed flashx, luna and deepseek-v4.1-flash-1017 are in core's CLAUDE.md. */
export const TESTED_MODELS = [
  'z-ai/glm-5.3-flashx',
  'deepseek/deepseek-v4.1-flash-1017',
  'z-ai/glm-5.3-flash',
  'openai/gpt-6-luna',
  'deepseek/deepseek-v4-flash',
  'openai/gpt-5-mini',
  'google/gemini-3.1-flash-lite',
] as const;

/** Beside the model setting, in settings.jsonc and on the Settings page alike. */
export const PAID_MODEL_NOTE = `The model every gate asks, as OpenRouter (or the API at OPENROUTER_URL) names it. Tested, best first: ${TESTED_MODELS.join(', ')} (weakest). openai/gpt-6-luna costs about an eighth of z-ai/glm-5.3-flashx per posting and drops more fullstack roles.`;

/** What an install asks until the setting is changed: the model the bench figures in
 *  CLAUDE.md were measured on. */
export const DEFAULT_PAID_MODEL = 'z-ai/glm-5.3-flashx';
