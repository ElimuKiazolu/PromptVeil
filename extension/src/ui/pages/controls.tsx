/**
 * Controls shared by the popup and the options page, on the brand tokens
 * (Tailwind), light and dark, keyboard and screen-reader friendly.
 */
import { useId, type ReactNode } from 'react';

export function Switch({
  label,
  description,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <div>
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        {description === undefined ? null : (
          <p
            id={`${id}-d`}
            className="text-[13px] text-graphite/80 dark:text-mist/80"
          >
            {description}
          </p>
        )}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={description === undefined ? undefined : `${id}-d`}
        disabled={disabled}
        onClick={() => {
          onChange(!checked);
        }}
        className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-spruce disabled:opacity-50 dark:focus-visible:outline-mist ${
          checked
            ? 'border-spruce bg-spruce dark:border-mist dark:bg-mist'
            : 'border-graphite/40 bg-mist dark:border-mist/40 dark:bg-night'
        }`}
      >
        <span className="sr-only">{checked ? 'On' : 'Off'}</span>
        <span
          aria-hidden="true"
          className={`absolute top-0.5 h-4 w-4 rounded-full transition-[left] ${
            checked
              ? 'left-6 bg-mist dark:bg-night'
              : 'left-0.5 bg-graphite dark:bg-mist'
          }`}
        />
      </button>
    </div>
  );
}

export function Button({
  children,
  onClick,
  primary = false,
  danger = false,
  disabled = false,
  label,
}: {
  children: ReactNode;
  onClick: () => void;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  label?: string;
}) {
  const tone = primary
    ? 'border-spruce bg-spruce text-mist dark:border-mist dark:bg-mist dark:text-night'
    : danger
      ? 'border-brick text-brick dark:border-brick-light dark:text-brick-light'
      : 'border-graphite/30 text-graphite dark:border-mist/30 dark:text-mist';
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`rounded-md border px-3 py-1 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-spruce disabled:opacity-50 dark:focus-visible:outline-mist ${tone}`}
    >
      {children}
    </button>
  );
}

export function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md bg-copper-tint px-1.5 py-px text-copper-ink tabular-nums dark:bg-[#3a2418] dark:text-[#f0c6aa]">
      {children}
    </span>
  );
}

export function Notice({
  tone,
  children,
}: {
  tone: 'warning' | 'error' | 'note';
  children: ReactNode;
}) {
  const color =
    tone === 'error'
      ? 'border-brick text-brick dark:border-brick-light dark:text-brick-light'
      : tone === 'warning'
        ? 'border-mustard-ink text-graphite dark:border-mustard dark:text-mist'
        : 'border-graphite/30 text-graphite dark:border-mist/30 dark:text-mist';
  return (
    <p
      role={tone === 'note' ? undefined : 'alert'}
      className={`mt-2 rounded-md border px-2 py-1 text-[13px] ${color}`}
    >
      {children}
    </p>
  );
}
