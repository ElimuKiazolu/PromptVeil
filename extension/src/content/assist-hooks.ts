/**
 * Development builds: where the assisted live checks (src/content/assist.ts)
 * hear what the tab sent. The send path and the rename masking call these
 * only under import.meta.env.DEV; nothing listens until a run is armed.
 */
export const assistHooks: {
  /** The text about to be sent from a composer (masked or unchanged). */
  sent: ((text: string) => void) | null;
  /** The title a masked rename sends. */
  renamed: ((title: string) => void) | null;
} = { sent: null, renamed: null };
