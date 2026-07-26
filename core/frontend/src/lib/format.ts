/**
 * Fixed locale so server and client render identical strings. Once a second
 * language ships this reads from the active locale instead.
 */
const LOCALE = "en-GB";

const dateFormatter = new Intl.DateTimeFormat(LOCALE, {
  day: "numeric",
  month: "short",
  year: "numeric",
});

const dateTimeFormatter = new Intl.DateTimeFormat(LOCALE, {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const relativeFormatter = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });

export function formatDate(iso: string): string {
  return dateFormatter.format(new Date(iso));
}

export function formatDateTime(iso: string): string {
  return dateTimeFormatter.format(new Date(iso));
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "in 3 days" / "2 hours ago". Depends on the clock — render client-side. */
export function formatRelative(iso: string, from: number = Date.now()): string {
  const delta = new Date(iso).getTime() - from;
  const absolute = Math.abs(delta);

  if (absolute < HOUR) {
    return relativeFormatter.format(Math.round(delta / MINUTE), "minute");
  }
  if (absolute < DAY) {
    return relativeFormatter.format(Math.round(delta / HOUR), "hour");
  }
  if (absolute < 30 * DAY) {
    return relativeFormatter.format(Math.round(delta / DAY), "day");
  }
  return relativeFormatter.format(Math.round(delta / (30 * DAY)), "month");
}

/** "3 days" / "5 hours" — the bare span, for countdown copy. */
export function formatDuration(iso: string, from: number = Date.now()): string {
  const absolute = Math.abs(new Date(iso).getTime() - from);

  if (absolute < HOUR) {
    const minutes = Math.max(1, Math.round(absolute / MINUTE));
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  }
  if (absolute < DAY) {
    const hours = Math.round(absolute / HOUR);
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  const days = Math.round(absolute / DAY);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

export function isPast(iso: string, from: number = Date.now()): boolean {
  return new Date(iso).getTime() < from;
}

/** Percentage of `part` in `total`, clamped and rounded for display. */
export function percentage(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round(Math.min(100, Math.max(0, (part / total) * 100)));
}

/** `2026-07-26T18:00` — the value shape `<input type="datetime-local">` wants. */
export function toDateTimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
