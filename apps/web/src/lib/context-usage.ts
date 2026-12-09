import type { ChatUsage } from "./chat-fold";

const HIGH_PERCENT = 80;

/** The used share of the context window in whole percent, with no upper bound. */
export function contextPercent({ used, size }: ChatUsage): number {
  return Math.round((used / size) * 100);
}

export function contextHigh(usage: ChatUsage): boolean {
  return contextPercent(usage) >= HIGH_PERCENT;
}

/** `999`, `18k`, `1.5M`. A count that rounds to 1000k shows as `1M`. */
export function tokenCountText(count: number): string {
  if (count < 1000) {
    return String(count);
  }
  if (count < 999_500) {
    return `${String(Math.round(count / 1000))}k`;
  }
  return `${String(Math.round(count / 100_000) / 10)}M`;
}
