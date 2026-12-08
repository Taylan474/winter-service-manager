// Split one time range (e.g. 06:00-09:00) evenly across several streets.
// Each street gets a back-to-back slot in whole minutes. Leftover minutes go to
// the first streets, so the slots always add up exactly to the total time.
// Example: 06:00-06:10 for 3 streets -> 06:00-06:04, 06:04-06:07, 06:07-06:10

export interface TimeSlot {
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  minutes: number;
}

export function timeToMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function minutesToTime(total: number): string {
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// Returns null if the range is invalid or too short (less than 1 minute per street).
export function splitTimeRange(startTime: string, endTime: string, count: number): TimeSlot[] | null {
  if (!startTime || !endTime || count <= 0) return null;
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  const total = end - start;
  if (total < count) return null;

  const base = Math.floor(total / count);
  const extra = total % count;
  const slots: TimeSlot[] = [];
  let cursor = start;
  for (let i = 0; i < count; i++) {
    const minutes = base + (i < extra ? 1 : 0);
    slots.push({ startTime: minutesToTime(cursor), endTime: minutesToTime(cursor + minutes), minutes });
    cursor += minutes;
  }
  return slots;
}
