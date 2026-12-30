/**
 * The Review panel (S2): floats above the composer, as wide as it (at most
 * 720 px), at most half the window high and scrolling inside. It lists
 * every value found with its type, the value partly hidden (an eye button
 * shows it), why it was found, and the stand-in the AI will see; each row
 * has one choice. Send protected (Ctrl/Cmd+Enter) sends with the choices,
 * Cancel (Esc) closes and sends nothing. Focus stays in the panel while it
 * is open and goes back where it was.
 *
 * Plain DOM in the tab's layer; text through textContent only. Real values
 * are shown only inside the closed shadow root, which the page cannot read.
 */
import type {
  ReviewAnswer,
  ReviewItem,
  ReviewReason,
  ReviewRequest,
} from '@/src/core/review/types.ts';
import type { StandInCheck } from '@/src/core/surrogate/own.ts';
import type { RiskClue, RiskResult } from '@/src/core/risk/score.ts';
import type { PolicySaveRequest } from '@/src/shared/policy-protocol.ts';
import type { SiteId } from '@/src/shared/settings.ts';
import type { UiHost } from '../layer/host.ts';
import {
  answerOf,
  CHOICES,
  choiceLabel,
  choicesFor,
  initialModel,
  isMasked,
  partlyHidden,
  previewPieces,
  problemText,
  rulesOf,
  scopesFor,
  sendBlocker,
  withRow,
  type ReviewModel,
} from './model.ts';

export interface ReviewPanelOptions {
  readonly host: UiHost;
  readonly doc?: Document;
  /** The composer the panel floats above. */
  readonly anchor: () => Element | null;
  readonly site: SiteId;
  readonly siteName: string;
  readonly typeLabel: (item: ReviewItem) => string;
  /** Checks an own stand-in (format rules and collisions). */
  readonly check: (item: ReviewItem, standIn: string) => StandInCheck;
  /** Stores the rules the send makes; rejects when they cannot be saved. */
  readonly save: (rules: readonly PolicySaveRequest[]) => Promise<void>;
  /** The label of the user's concept a sentence is about (FB-1.4). */
  readonly conceptLabel?: (id: string) => string | undefined;
}

const REASONS: Readonly<Record<ReviewReason, string>> = {
  rule: 'Found by a format rule',
  model: 'Found by the on-device model',
  'name-list': 'Found in the name lists',
  'carry-over': 'Protected earlier in this tab',
  'site-record': 'Known from your other chats here',
  'your-list': 'On your always-mask list',
  concept: 'About a topic you protect',
};

const CLUE_WORDS: Readonly<Record<RiskClue, string>> = {
  AGE: 'an exact age',
  TOWN: 'a town',
  EMPLOYER: 'an employer or school',
  JOB: 'a job',
  DATE: 'a specific date',
  GENDER: 'gender',
  CONDITION: 'a health condition or distinctive role',
  FAMILY: 'family members',
  DIRECT: 'details sent as written',
  COMBINATION: 'several identifiers together',
};

/** "an exact age, a town and a job". */
export function riskWords(clues: readonly RiskClue[]): string {
  const words = clues.map((clue) => CLUE_WORDS[clue]);
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;
}

export function reviewCss(): string {
  return `
.panel {
  position: fixed;
  box-sizing: border-box;
  display: flex; flex-direction: column;
  max-height: 50vh;
  border-radius: 10px;
  border: 1px solid var(--pv-border);
  background: var(--pv-bg);
  color: var(--pv-fg);
  box-shadow: 0 8px 28px color-mix(in srgb, var(--color-night) 22%, transparent);
  pointer-events: auto;
  font-family: var(--pv-font);
}
@media (prefers-reduced-motion: no-preference) {
  .panel { animation: pv-panel-in 150ms ease-out; }
  @keyframes pv-panel-in { from { opacity: 0; transform: translateY(4px); } }
}
.head { display: flex; align-items: baseline; gap: 8px; padding: 12px 14px 6px; }
.head h2 { margin: 0; font-size: 16px; font-weight: 500; }
.risk { margin-left: auto; padding: 1px 8px; border-radius: 6px; font-size: 13px; font-weight: 500; border: 1px solid currentColor; }
.risk[hidden], .risk-note[hidden] { display: none; }
.risk[data-level='medium'] { color: var(--pv-warning); }
.risk[data-level='high'] { color: var(--pv-error); }
.risk-note { margin: 0 14px 8px; font-size: 13px; color: var(--pv-error); }
.sub { margin: 0 14px 8px; font-size: 13px; color: var(--pv-muted); }
.rows { overflow: auto; padding: 0 14px; flex: 1 1 auto; }
.group { margin: 10px 0 4px; font-size: 13px; font-weight: 500; color: var(--pv-muted); }
.row {
  display: grid;
  grid-template-columns: minmax(100px, 1fr) minmax(120px, 1.3fr) minmax(120px, 1.3fr) auto;
  align-items: center; gap: 8px;
  padding: 8px 0;
  border-top: 1px solid var(--pv-border);
}
.type { font-weight: 500; }
.why { display: block; font-size: 12px; color: var(--pv-muted); font-weight: 400; }
.real { display: flex; align-items: center; gap: 4px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.chip {
  display: inline-block; padding: 1px 6px; border-radius: 6px;
  background: var(--pv-chip-bg); color: var(--pv-chip-fg);
  font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.as-written { font-size: 13px; color: var(--pv-muted); }
select, input, button { font: inherit; font-size: 13px; color: inherit; }
select, input {
  background: var(--pv-bg); border: 1px solid var(--pv-border); border-radius: 6px; padding: 3px 6px;
}
.own { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.own label { font-size: 13px; }
.own input { min-width: 220px; }
.msg { grid-column: 1 / -1; margin: 0; font-size: 13px; display: flex; gap: 6px; }
.msg[data-kind='error'] { color: var(--pv-error); }
.msg[data-kind='warning'] { color: var(--pv-warning); }
.msg[data-kind='note'] { color: var(--pv-muted); }
.eye {
  border: 0; background: transparent; cursor: pointer; padding: 0 2px; border-radius: 4px; color: var(--pv-muted);
}
.preview-toggle {
  margin: 8px 14px 0; align-self: flex-start;
  background: transparent; border: 0; padding: 2px 0; cursor: pointer; color: var(--pv-fg);
  text-decoration: underline; text-underline-offset: 2px;
}
.preview {
  margin: 6px 14px 0; padding: 8px; border-radius: 6px;
  border: 1px solid var(--pv-border); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 160px; overflow: auto;
}
.preview[hidden] { display: none; }
.foot { display: flex; justify-content: flex-end; align-items: center; gap: 10px; padding: 10px 14px 12px; }
.blocker { margin-right: auto; font-size: 13px; color: var(--pv-error); }
.cancel { background: transparent; border: 1px solid var(--pv-border); border-radius: 6px; padding: 4px 12px; cursor: pointer; }
.send {
  background: var(--pv-primary-bg); color: var(--pv-primary-fg);
  border: 1px solid var(--pv-primary-bg); border-radius: 6px; padding: 4px 14px; cursor: pointer; font-weight: 500;
}
.send[aria-disabled='true'] { opacity: 0.55; cursor: not-allowed; }
button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid var(--pv-focus); outline-offset: 2px; }
@media (max-width: 560px) {
  .row { grid-template-columns: 1fr 1fr; }
}
`;
}

/** Keeps Tab inside `root`. */
function trapFocus(root: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== 'Tab') return;
  const focusable = [
    ...root.querySelectorAll<HTMLElement>('button, select, input'),
  ].filter((element) => !element.hidden && element.offsetParent !== null);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (first === undefined || last === undefined) return;
  const active =
    root.getRootNode() instanceof ShadowRoot
      ? (root.getRootNode() as ShadowRoot).activeElement
      : root.ownerDocument.activeElement;
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

let open: { close: () => void } | null = null;

/** True while a panel is open in this tab. */
export function isReviewOpen(): boolean {
  return open !== null;
}

/**
 * Shows the panel for one send; resolves with the user's choices (after
 * the rules they made are saved), or null when they cancel.
 */
export function openReviewPanel(
  request: ReviewRequest,
  options: ReviewPanelOptions,
): Promise<ReviewAnswer | null> {
  open?.close();
  const doc = options.doc ?? document;
  const win = doc.defaultView;
  const container = options.host.part('review', reviewCss());
  const returnFocus =
    doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
  let model: ReviewModel = initialModel(request);
  const revealed = new Set<string>();

  return new Promise<ReviewAnswer | null>((resolve) => {
    let settled = false;
    const panel = doc.createElement('section');
    panel.className = 'panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'pv-review-title');
    panel.setAttribute('aria-describedby', 'pv-review-sub');

    const head = doc.createElement('div');
    head.className = 'head';
    const title = doc.createElement('h2');
    title.id = 'pv-review-title';
    const count = request.items.length;
    title.textContent =
      count === 0
        ? 'PromptVeil found nothing to protect'
        : count === 1
          ? 'PromptVeil found 1 item'
          : `PromptVeil found ${count.toString()} items`;
    const riskChip = doc.createElement('span');
    riskChip.className = 'risk';
    head.append(title, riskChip);
    const riskNote = doc.createElement('p');
    riskNote.className = 'risk-note';
    riskNote.setAttribute('role', 'alert');
    /** The second click a High risk needs before sending (U10). */
    let riskConfirmed = false;
    const sub = doc.createElement('p');
    sub.className = 'sub';
    sub.id = 'pv-review-sub';
    const possible = request.items.some((item) => item.status === 'possible');
    sub.textContent = possible
      ? 'Some items may be personal data. They’re masked unless you choose otherwise.'
      : 'The AI will see stand-ins. You’ll see your real data.';

    const rows = doc.createElement('div');
    rows.className = 'rows';

    const previewToggle = doc.createElement('button');
    previewToggle.type = 'button';
    previewToggle.className = 'preview-toggle';
    previewToggle.textContent = 'Show what the AI will receive';
    previewToggle.setAttribute('aria-expanded', 'false');
    previewToggle.setAttribute('aria-controls', 'pv-review-preview');
    const preview = doc.createElement('div');
    preview.className = 'preview';
    preview.id = 'pv-review-preview';
    preview.hidden = true;
    preview.setAttribute('aria-label', 'What the AI will receive');

    const foot = doc.createElement('div');
    foot.className = 'foot';
    const blocker = doc.createElement('p');
    blocker.className = 'blocker';
    blocker.setAttribute('aria-live', 'polite');
    const cancel = doc.createElement('button');
    cancel.type = 'button';
    cancel.className = 'cancel';
    cancel.textContent = 'Cancel';
    const send = doc.createElement('button');
    send.type = 'button';
    send.className = 'send';
    send.textContent = 'Send protected';
    foot.append(blocker, cancel, send);

    panel.append(head, sub, riskNote, rows, previewToggle, preview, foot);
    container.append(panel);

    const renderPreview = (): void => {
      preview.replaceChildren(
        ...previewPieces(model).map((piece) => {
          if (!piece.standIn) return doc.createTextNode(piece.text);
          const chip = doc.createElement('span');
          chip.className = 'chip';
          chip.textContent = piece.text;
          return chip;
        }),
      );
    };

    const currentRisk = (): RiskResult | null =>
      request.riskOf?.(answerOf(model)) ?? request.risk ?? null;
    const renderRisk = (): void => {
      const risk = currentRisk();
      const level = risk?.level ?? 'low';
      riskChip.hidden = level === 'low';
      riskChip.setAttribute('data-level', level);
      riskChip.textContent = level === 'high' ? 'Risk: high' : 'Risk: medium';
      riskNote.hidden = level !== 'high';
      riskNote.textContent =
        risk === null || level !== 'high'
          ? ''
          : `Together these details could identify you: ${riskWords(risk.clues)}.`;
      if (level !== 'high') riskConfirmed = false;
      send.textContent =
        level !== 'high'
          ? 'Send protected'
          : riskConfirmed
            ? 'Click again to send anyway'
            : 'Send anyway';
    };
    const renderFoot = (): void => {
      const reason = sendBlocker(model);
      blocker.textContent = reason ?? '';
      send.setAttribute('aria-disabled', reason === null ? 'false' : 'true');
      renderRisk();
    };

    const message = (
      kind: 'error' | 'warning' | 'note',
      text: string,
      id: string,
    ): HTMLElement => {
      const line = doc.createElement('p');
      line.className = 'msg';
      line.id = id;
      line.setAttribute('data-kind', kind);
      const mark = doc.createElement('span');
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = kind === 'note' ? 'ⓘ' : '!';
      const words = doc.createElement('span');
      words.textContent = kind === 'error' ? `Can’t use this: ${text}` : text;
      line.append(mark, words);
      return line;
    };

    const renderRows = (focusKey?: string, focusWhat?: 'own'): void => {
      rows.replaceChildren();
      let group: string | null = null;
      for (const [index, row] of model.rows.entries()) {
        const { item } = row;
        const groupName =
          item.status === 'possible'
            ? 'Possible personal data'
            : item.status === 'kept'
              ? 'Well-known names, sent as written unless you mask them'
              : null;
        if (groupName !== group && groupName !== null) {
          const heading = doc.createElement('p');
          heading.className = 'group';
          heading.textContent = groupName;
          rows.append(heading);
        }
        group = groupName;
        const id = `pv-row-${index.toString()}`;
        const line = doc.createElement('div');
        line.className = 'row';
        line.setAttribute('role', 'group');
        line.setAttribute('aria-labelledby', `${id}-type`);

        const type = doc.createElement('div');
        type.className = 'type';
        type.id = `${id}-type`;
        type.textContent = options.typeLabel(item);
        const why = doc.createElement('span');
        why.className = 'why';
        const topic =
          item.concept === undefined
            ? undefined
            : options.conceptLabel?.(item.concept);
        why.textContent =
          REASONS[item.reason] +
          (topic === undefined ? '' : `: ${topic}`) +
          (item.count > 1 ? ` · ${item.count.toString()} times` : '');
        type.append(why);

        const real = doc.createElement('div');
        real.className = 'real';
        const shown = doc.createElement('span');
        const isRevealed = revealed.has(item.key);
        shown.textContent = isRevealed
          ? item.item.value
          : partlyHidden(item.item.value);
        const eye = doc.createElement('button');
        eye.type = 'button';
        eye.className = 'eye';
        eye.textContent = isRevealed ? '◉' : '◎';
        eye.setAttribute('aria-pressed', isRevealed ? 'true' : 'false');
        eye.setAttribute('aria-label', 'Show the real value');
        eye.addEventListener('click', () => {
          if (revealed.has(item.key)) revealed.delete(item.key);
          else revealed.add(item.key);
          renderRows(item.key);
        });
        real.append(shown, eye);

        const ai = doc.createElement('div');
        if (isMasked(row.choice)) {
          const chip = doc.createElement('span');
          chip.className = 'chip';
          const own = row.choice === 'own' ? row.own.trim() : '';
          chip.textContent = own !== '' && !item.existing ? own : item.standIn;
          chip.setAttribute('aria-label', `The AI sees ${chip.textContent}`);
          ai.append(chip);
        } else {
          const written = doc.createElement('span');
          written.className = 'as-written';
          written.textContent = 'Sent as written';
          ai.append(written);
        }

        const select = doc.createElement('select');
        select.setAttribute(
          'aria-label',
          `What to do with this ${options.typeLabel(item).toLowerCase()}`,
        );
        select.setAttribute('data-key', item.key);
        for (const choice of choicesFor(item)) {
          const option = doc.createElement('option');
          option.value = choice;
          option.textContent = choiceLabel(choice, item);
          option.selected = choice === row.choice;
          select.append(option);
        }
        select.addEventListener('change', () => {
          const choice = CHOICES.find((entry) => entry === select.value);
          if (choice === undefined) return;
          model = withRow(model, item.key, { choice });
          renderRows(item.key, choice === 'own' ? 'own' : undefined);
        });
        line.append(type, real, ai, select);

        if (
          row.choice === 'always' ||
          row.choice === 'never' ||
          row.choice === 'own'
        ) {
          const own = doc.createElement('div');
          own.className = 'own';
          if (row.choice === 'own') {
            const label = doc.createElement('label');
            label.textContent = 'Your stand-in';
            label.htmlFor = `${id}-own`;
            const input = doc.createElement('input');
            input.id = `${id}-own`;
            input.type = 'text';
            input.autocomplete = 'off';
            input.spellcheck = false;
            input.value = row.own;
            input.setAttribute('aria-describedby', `${id}-msg`);
            input.addEventListener('input', () => {
              const text = input.value;
              model = withRow(model, item.key, {
                own: text,
                check: text.trim() === '' ? null : options.check(item, text),
              });
              renderMessages(line, row.item, id);
              renderFoot();
              if (!preview.hidden) renderPreview();
              const chip = ai.querySelector('.chip');
              if (chip !== null) {
                chip.textContent =
                  text.trim() !== '' && !item.existing
                    ? text.trim()
                    : item.standIn;
              }
            });
            own.append(label, input);
          }
          const scopeLabel = doc.createElement('label');
          scopeLabel.textContent = 'Applies';
          scopeLabel.htmlFor = `${id}-scope`;
          const scope = doc.createElement('select');
          scope.id = `${id}-scope`;
          for (const value of scopesFor(options.site)) {
            const option = doc.createElement('option');
            option.value = value;
            option.textContent =
              value === 'everywhere'
                ? 'On every site'
                : `On ${options.siteName} only`;
            option.selected = value === row.scope;
            scope.append(option);
          }
          scope.addEventListener('change', () => {
            const value = scopesFor(options.site).find(
              (entry) => entry === scope.value,
            );
            if (value !== undefined)
              model = withRow(model, item.key, { scope: value });
          });
          own.append(scopeLabel, scope);
          line.append(own);
        }
        rows.append(line);
        renderMessages(line, row.item, id);
        if (focusKey === item.key) {
          const target =
            focusWhat === 'own'
              ? line.querySelector<HTMLElement>('input')
              : select;
          target?.focus();
        }
      }
      renderFoot();
      if (!preview.hidden) renderPreview();
    };

    /** The row's checks and notes, under it. */
    const renderMessages = (
      line: HTMLElement,
      item: ReviewItem,
      id: string,
    ): void => {
      for (const old of line.querySelectorAll('.msg')) old.remove();
      const row = model.rows.find((entry) => entry.item.key === item.key);
      if (row === undefined) return;
      const lines: HTMLElement[] = [];
      if (row.choice === 'own' && row.check !== null) {
        for (const problem of row.check.errors) {
          lines.push(message('error', problemText(problem), `${id}-msg`));
        }
        for (const problem of row.check.warnings) {
          lines.push(message('warning', problemText(problem), `${id}-msg`));
        }
      }
      if (row.choice === 'own' && item.existing) {
        lines.push(
          message(
            'note',
            `This chat already uses ${item.standIn}; your stand-in applies in new chats.`,
            `${id}-note`,
          ),
        );
      }
      if (row.choice === 'release' || row.choice === 'never') {
        lines.push(
          message(
            'note',
            row.choice === 'never'
              ? 'Goes to the AI as written, now and in later messages.'
              : 'Goes to the AI as written in this message only.',
            `${id}-note`,
          ),
        );
      }
      line.append(...lines);
    };

    const layout = (): void => {
      const rect = options.anchor()?.getBoundingClientRect() ?? null;
      const viewWidth = win?.innerWidth ?? 800;
      const viewHeight = win?.innerHeight ?? 600;
      const visible = rect !== null && rect.width > 0 && rect.top > 0;
      const width = Math.min(
        720,
        visible ? Math.max(rect.width, 360) : viewWidth - 32,
        viewWidth - 16,
      );
      const left = visible
        ? Math.min(
            Math.max(8, rect.left + (rect.width - width) / 2),
            viewWidth - width - 8,
          )
        : (viewWidth - width) / 2;
      panel.style.width = `${width.toString()}px`;
      panel.style.left = `${left.toString()}px`;
      const bottom = visible ? viewHeight - rect.top + 8 : 16;
      panel.style.bottom = `${Math.max(8, bottom).toString()}px`;
    };

    const finish = (answer: ReviewAnswer | null): void => {
      if (settled) return;
      settled = true;
      win?.removeEventListener('resize', layout);
      clearInterval(timer);
      panel.remove();
      options.host.remove('review');
      open = null;
      returnFocus?.focus();
      resolve(answer);
    };

    const trySend = async (): Promise<void> => {
      if (
        sendBlocker(model) !== null ||
        send.getAttribute('aria-busy') === 'true'
      ) {
        renderFoot();
        return;
      }
      if (currentRisk()?.level === 'high' && !riskConfirmed) {
        // High risk: one more click (U10).
        riskConfirmed = true;
        renderRisk();
        return;
      }
      send.setAttribute('aria-busy', 'true');
      try {
        const rules = rulesOf(model);
        if (rules.length > 0) await options.save(rules);
        finish(answerOf(model));
      } catch {
        // Nothing is sent when the choices cannot be kept (fail closed).
        send.removeAttribute('aria-busy');
        blocker.textContent =
          'Your choices couldn’t be saved, so nothing was sent. Try again.';
      }
    };

    previewToggle.addEventListener('click', () => {
      const show = preview.hidden;
      preview.hidden = !show;
      previewToggle.setAttribute('aria-expanded', show ? 'true' : 'false');
      previewToggle.textContent = show
        ? 'Hide what the AI will receive'
        : 'Show what the AI will receive';
      if (show) renderPreview();
    });
    cancel.addEventListener('click', () => {
      finish(null);
    });
    send.addEventListener('click', () => {
      void trySend();
    });
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
        return;
      }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        event.stopPropagation();
        void trySend();
        return;
      }
      trapFocus(panel, event);
      // Keys typed in the panel stay in it (the site's shortcuts never see
      // them).
      event.stopPropagation();
    });
    win?.addEventListener('resize', layout);
    const timer = setInterval(layout, 500);
    open = {
      close: () => {
        finish(null);
      },
    };
    renderRows();
    layout();
    // The first choice to make, else the send button.
    const first = panel.querySelector<HTMLElement>('select') ?? send;
    first.focus();
  });
}

/** Closes an open panel as cancelled (the page left the chat). */
export function closeReviewPanel(): void {
  open?.close();
}
