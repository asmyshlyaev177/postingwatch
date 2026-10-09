// No imports: the dashboard bundles this file for the captcha select.

export const BOT_BYPASS_MODES = ['off', 'auto', 'manual'] as const;
export type BotBypassMode = (typeof BOT_BYPASS_MODES)[number];
