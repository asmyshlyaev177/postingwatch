// No imports: the dashboard bundles this file for the captcha select.

export const BOT_BYPASS_MODES = ['off', 'auto', 'manual'] as const;
export type BotBypassMode = (typeof BOT_BYPASS_MODES)[number];

/** An unrecognised value falls back to the default, auto, rather than silently turning captcha handling off. */
export function parseBotBypassMode(raw: string | undefined): BotBypassMode {
  const mode = (raw ?? '').trim().toLowerCase();
  return BOT_BYPASS_MODES.find((m) => m === mode) ?? 'auto';
}
