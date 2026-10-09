import { detectBotWall, type BotWall, type PageSignals } from './anti-bot/bot-bypass.js';
import { detectOutage } from './outage.js';

export interface PageVerdict {
  wall: BotWall | null;
  /** Why the posting waits for the next fetch: the page said nothing of it. */
  retryReason?: string;
}

/** The wall verdict first, on every path: a wall can answer 503 like an outage. */
export function judgePageAnswer(
  signals: PageSignals | null,
  navigationError?: string,
): PageVerdict {
  const wall = signals && detectBotWall(signals);
  if (wall) return { wall };
  const status = signals?.status ?? 0;
  return { wall: null, retryReason: detectOutage({ status, navigationError }) ?? undefined };
}
