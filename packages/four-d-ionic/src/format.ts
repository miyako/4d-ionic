import { normalizeDate } from '@miyako/four-d';

export type Choice = { value: unknown; label: string };

/** Date attribute in the user's locale; the day never shifts with the time zone. */
export function formatDate(value: unknown, locale?: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  const iso = normalizeDate(value);
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
}

/** Time attribute (milliseconds) as `HH:MM[:SS]`. */
export function formatTime(value: number | null | undefined, seconds = false): string {
  if (value === null || value === undefined) return '';
  const total = Math.floor(Math.abs(value) / 1000);
  const parts = [Math.floor(total / 3600), Math.floor(total / 60) % 60, ...(seconds ? [total % 60] : [])];
  return (value < 0 ? '-' : '') + parts.map((n) => String(n).padStart(2, '0')).join(':');
}

/** `HH:MM[:SS]` to milliseconds; undefined when it is not a time. */
export function parseTime(text: string): number | undefined {
  const match = /^(-?)(\d{1,3}):([0-5]\d)(?::([0-5]\d))?$/.exec(text.trim());
  if (!match) return undefined;
  const ms = (Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] ?? 0)) * 1000;
  return match[1] ? -ms : ms;
}

export const formatBoolean = (value: boolean | null | undefined, labels: { true: string; false: string; null?: string } = { true: 'Yes', false: 'No' }): string =>
  (value === null || value === undefined ? labels.null ?? '' : value ? labels.true : labels.false);

export const formatChoice = (value: unknown, choices: readonly Choice[]): string => choices.find((c) => c.value === value)?.label ?? (value === null || value === undefined ? '' : String(value));
