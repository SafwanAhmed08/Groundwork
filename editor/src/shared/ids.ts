let counter = 0;

/** Short unique id, e.g. "step-3k9a". Good enough for one session. */
export function uid(prefix: string): string {
  counter += 1;
  return `${prefix}-${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Colours for follow-up threads, in order. The editor highlight and the panel card share the colour. */
export const FOLLOW_UP_COLORS = ['#c792ea', '#ff9e64', '#7dcfff', '#9ece6a', '#f7768e', '#e0af68'];
