/** Wait dates stay short; only imminent waits need a clock time. Calendar-day
 * comparison (rather than 24-hour arithmetic) also handles local DST changes. */
export function goalWaitDateOptions(at: number, now = Date.now()): Intl.DateTimeFormatOptions {
  const date = new Date(at),
    today = new Date(now);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const sameDay = (other: Date) =>
    date.getFullYear() === other.getFullYear() &&
    date.getMonth() === other.getMonth() &&
    date.getDate() === other.getDate();
  return {
    day: "numeric",
    month: "short",
    ...(sameDay(today) || sameDay(tomorrow)
      ? ({ hour: "numeric", minute: "2-digit" } as const)
      : {}),
  };
}
export function goalWaitDate(at: number, now = Date.now(), locale?: string): string {
  return new Intl.DateTimeFormat(locale, goalWaitDateOptions(at, now)).format(at);
}

/** Calendar dates describe explicit records, never a worker heartbeat. */
export function goalRecordTime(at: number, now = Date.now(), locale?: string): string {
  const date = new Date(at),
    today = new Date(now);
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  return new Intl.DateTimeFormat(locale, {
    ...(sameDay
      ? {}
      : {
          month: "short",
          day: "numeric",
          ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
        }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}
