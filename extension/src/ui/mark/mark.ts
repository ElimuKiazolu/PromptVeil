/**
 * The status mark (S1): the brand mark at 24 px in a 32 px button just
 * above the composer's top-right corner (outside the composer, so it never
 * covers the site's send button or model picker). Its state is always shown
 * by shape and text, never by colour alone; changes worth hearing are read
 * out by a polite live region. Activating it opens the Review panel (or the
 * last send's summary when the composer is empty).
 */
import type { UiHost } from '../layer/host.ts';

/**
 * Why a send was not made, in the user's terms: the site was still
 * answering (its Stop button showed), the prompt changed during the check,
 * the protected text could not be handed to the site, the user's rules
 * could not be read, or the check itself failed.
 */
export type BlockCause =
  | 'busy'
  | 'changed'
  | 'handoff'
  | 'rules'
  /** The message is about a topic the user chose to block (FB-1.4). */
  | 'topic'
  | 'check';

export type MarkState =
  | { readonly kind: 'protecting' }
  | { readonly kind: 'checking' }
  | {
      readonly kind: 'masked';
      readonly count: number;
      /** The sent message's risk (TR-K2), Medium or High only. */
      readonly risk?: 'medium' | 'high';
    }
  | { readonly kind: 'blocked'; readonly cause?: BlockCause }
  | { readonly kind: 'paused' }
  | { readonly kind: 'error' };

export interface StatusMarkOptions {
  readonly host: UiHost;
  readonly doc?: Document;
  /** The composer the mark sits next to (looked up on every layout). */
  readonly anchor: () => Element | null;
  /** The user activated the mark (click, Enter, Space). */
  readonly onActivate: () => void;
  /** Site name for the texts ("ChatGPT"). */
  readonly siteName: string;
  /** Added to the tooltip, e.g. the active work profile. */
  readonly detail?: () => string | null;
}

export interface StatusMark {
  set(state: MarkState): void;
  state(): MarkState;
  /** Re-reads the composer's position. */
  layout(): void;
  /** The mark's button (to place the summary and give the focus back). */
  element(): HTMLElement;
  dispose(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SIZE = 32;
const GAP = 6;
/** The masked count shows this long, then the mark is back to on. */
export const MASKED_MS = 4_000;

/** The text for a state (tooltip, accessible name). */
export function markText(state: MarkState, siteName: string): string {
  switch (state.kind) {
    case 'protecting':
      return 'PromptVeil is on for this chat';
    case 'checking':
      return 'PromptVeil is checking your message';
    case 'masked': {
      const base =
        state.count === 1
          ? 'PromptVeil protected 1 item in your last message'
          : `PromptVeil protected ${state.count.toString()} items in your last message`;
      return state.risk === undefined
        ? base
        : `${base}. Re-identification risk: ${state.risk}`;
    }
    case 'blocked':
      switch (state.cause) {
        case 'busy':
          return `${siteName} is still answering. Nothing was sent; send again when it has finished.`;
        case 'changed':
          return 'Your message changed while PromptVeil checked it. Nothing was sent; send it again.';
        case 'handoff':
          return `PromptVeil couldn't hand the protected message to ${siteName}. Nothing was sent.`;
        case 'rules':
          return "PromptVeil couldn't read your rules, so nothing was sent. Try again.";
        case 'topic':
          return 'This message is about a topic you chose to block, so nothing was sent. Edit it and send again.';
        default:
          return "PromptVeil couldn't check this message. Nothing was sent.";
      }
    case 'paused':
      return `PromptVeil is paused on ${siteName}. Messages go out as you type them.`;
    case 'error':
      return "PromptVeil can't protect this tab. Reload the page.";
  }
}

export function markCss(): string {
  return `
.mark-wrap { position: fixed; pointer-events: auto; }
.mark-wrap[hidden] { display: none; }
.mark {
  box-sizing: border-box;
  width: ${SIZE.toString()}px; height: ${SIZE.toString()}px;
  padding: 3px;
  border-radius: 10px;
  border: 1px solid var(--pv-border);
  background: var(--pv-bg);
  color: var(--pv-fg);
  cursor: pointer;
  display: grid; place-items: center;
  position: relative;
}
.mark:focus-visible { outline: 2px solid var(--pv-focus); outline-offset: 2px; }
.mark svg { width: 24px; height: 24px; display: block; }
.dots circle { fill: var(--color-spruce); }
.layer[data-theme='dark'] .dots circle { fill: var(--color-mist); }
.ring { fill: none; stroke: var(--color-copper); stroke-width: 4; }
.layer[data-theme='dark'] .ring { stroke: var(--color-copper-light); }
.badge {
  position: absolute; top: -6px; right: -6px;
  min-width: 16px; height: 16px; padding: 0 4px; box-sizing: border-box;
  border-radius: 8px;
  background: var(--color-copper-ink); color: var(--color-mist);
  font: 500 11px/16px var(--pv-font);
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.layer[data-theme='dark'] .badge { background: var(--color-copper-tint); color: var(--color-copper-ink); }
.badge[hidden], .flag[hidden] { display: none; }
.flag {
  position: absolute; bottom: -5px; right: -5px;
  width: 14px; height: 14px; border-radius: 7px;
  font: 500 10px/14px var(--pv-font); text-align: center;
}
.mark[data-state='paused'] .dots circle { fill: var(--color-sage); }
.mark[data-state='paused'] .ring { stroke-width: 1.5; }
.mark[data-state='paused'] .flag { background: var(--pv-fg); color: var(--pv-bg); }
.mark[data-state='blocked'] .ring,
.mark[data-state='error'] .ring { stroke: var(--pv-warning); }
.mark[data-state='blocked'] .flag,
.mark[data-state='error'] .flag { background: var(--pv-warning); color: var(--pv-bg); }
.layer[data-theme='dark'] .mark[data-state='blocked'] .flag,
.layer[data-theme='dark'] .mark[data-state='error'] .flag { color: var(--color-night); }
.tip {
  position: absolute; right: 0; bottom: calc(100% + 6px);
  width: max-content; max-width: 260px;
  padding: 6px 8px; border-radius: 6px;
  background: var(--pv-fg); color: var(--pv-bg);
  font: 400 13px/1.35 var(--pv-font);
  pointer-events: none;
  visibility: hidden;
}
.mark-wrap:hover .tip, .mark:focus-visible + .tip { visibility: visible; }
@media (prefers-reduced-motion: no-preference) {
  .mark[data-state='checking'] .dots { animation: pv-step 3s steps(6) infinite; transform-origin: 32px 32px; }
  @keyframes pv-step { to { transform: rotate(360deg); } }
}
@media (prefers-reduced-motion: reduce) {
  .mark[data-state='checking'] .ring { animation: pv-dim 1s ease-in-out 1; }
  @keyframes pv-dim { 50% { opacity: 0.35; } }
}
`;
}

/** The full brand mark (04 §2.2), 64 × 64 grid. */
function brandMark(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('aria-hidden', 'true');
  const ring = doc.createElementNS(SVG_NS, 'circle');
  ring.setAttribute('class', 'ring');
  ring.setAttribute('cx', '32');
  ring.setAttribute('cy', '32');
  ring.setAttribute('r', '8');
  const dots = doc.createElementNS(SVG_NS, 'g');
  dots.setAttribute('class', 'dots');
  for (const [cx, cy] of [
    [32, 10],
    [51.05, 21],
    [51.05, 43],
    [32, 54],
    [12.95, 43],
    [12.95, 21],
  ] as const) {
    const dot = doc.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', cx.toString());
    dot.setAttribute('cy', cy.toString());
    dot.setAttribute('r', '5');
    dots.append(dot);
  }
  svg.append(ring, dots);
  return svg;
}

export function createStatusMark(options: StatusMarkOptions): StatusMark {
  const doc = options.doc ?? document;
  const win = doc.defaultView;
  const container = options.host.part('mark', markCss());
  const wrap = doc.createElement('div');
  wrap.className = 'mark-wrap';
  wrap.hidden = true;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'mark';
  const tipId = 'pv-mark-tip';
  const tip = doc.createElement('div');
  tip.className = 'tip';
  tip.id = tipId;
  tip.setAttribute('role', 'tooltip');
  button.setAttribute('aria-describedby', tipId);
  const badge = doc.createElement('span');
  badge.className = 'badge';
  badge.hidden = true;
  badge.setAttribute('aria-hidden', 'true');
  const flag = doc.createElement('span');
  flag.className = 'flag';
  flag.hidden = true;
  flag.setAttribute('aria-hidden', 'true');
  button.append(brandMark(doc), badge, flag);
  // Read out without a role: a status role would also make the mark look
  // like a notice to assistive technology.
  const live = doc.createElement('div');
  live.className = 'sr-only';
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('aria-atomic', 'true');
  wrap.append(button, tip);
  container.append(wrap, live);

  let current: MarkState = { kind: 'protecting' };
  let maskedTimer: ReturnType<typeof setTimeout> | null = null;

  const render = (): void => {
    const detail = options.detail?.() ?? null;
    const text = markText(current, options.siteName);
    button.setAttribute('data-state', current.kind);
    button.setAttribute('aria-label', `PromptVeil: ${text}`);
    // The active work profile: in the tooltip and as the description.
    if (detail === null) button.removeAttribute('aria-description');
    else button.setAttribute('aria-description', detail);
    tip.textContent = detail === null ? text : `${text} · ${detail}`;
    badge.hidden = current.kind !== 'masked';
    badge.textContent =
      current.kind === 'masked' ? Math.min(current.count, 99).toString() : '';
    flag.hidden = !['paused', 'blocked', 'error'].includes(current.kind);
    flag.textContent = current.kind === 'paused' ? '‖' : '!';
  };

  const layout = (): void => {
    const anchor = options.anchor();
    const rect = anchor?.getBoundingClientRect() ?? null;
    const viewHeight = win?.innerHeight ?? 0;
    const visible =
      rect !== null &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom > 0 &&
      rect.top < viewHeight;
    wrap.hidden = !visible;
    if (!visible) return;
    const top = Math.max(GAP, rect.top - SIZE - GAP);
    const left = Math.max(GAP, rect.right - SIZE);
    wrap.style.top = `${top.toString()}px`;
    wrap.style.left = `${left.toString()}px`;
  };

  button.addEventListener('click', () => {
    options.onActivate();
  });
  const listenerOptions = { capture: true, passive: true } as const;
  win?.addEventListener('scroll', layout, listenerOptions);
  win?.addEventListener('resize', layout, listenerOptions);
  // The composer moves and re-renders with the site (new chats, streaming
  // replies): its place is read again every half second, off the send path.
  const timer = setInterval(layout, 500);

  render();
  layout();

  return {
    set(state) {
      if (maskedTimer !== null) clearTimeout(maskedTimer);
      maskedTimer = null;
      const announce =
        state.kind !== current.kind ||
        (state.kind === 'masked' &&
          current.kind === 'masked' &&
          state.count !== current.count);
      current = state;
      render();
      if (
        announce &&
        state.kind !== 'protecting' &&
        state.kind !== 'checking'
      ) {
        live.textContent = markText(state, options.siteName);
      }
      if (state.kind === 'masked') {
        maskedTimer = setTimeout(() => {
          maskedTimer = null;
          if (current.kind === 'masked') {
            current = { kind: 'protecting' };
            render();
          }
        }, MASKED_MS);
      }
    },
    state: () => current,
    layout,
    element: () => button,
    dispose() {
      clearInterval(timer);
      if (maskedTimer !== null) clearTimeout(maskedTimer);
      win?.removeEventListener('scroll', layout, listenerOptions);
      win?.removeEventListener('resize', layout, listenerOptions);
      options.host.remove('mark');
    },
  };
}
