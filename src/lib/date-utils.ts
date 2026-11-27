// Date helpers that use the device's LOCAL calendar day.
// Do not use date.toISOString().split("T")[0] for calendar dates: that is the UTC day,
// which is the previous day between 00:00 and 01:00 (02:00 in summer) in Germany.

// Date -> "YYYY-MM-DD" (local day)
export function toLocalDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Today as "YYYY-MM-DD" (local day)
export function todayString(): string {
  return toLocalDateString(new Date());
}
