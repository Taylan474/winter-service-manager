// Work log activities (what was done on a street)
// Stored in work_logs.activities as TEXT[] (see supabase/migrations/001_work_log_activities.sql)

export type Activity = "schnee" | "salz" | "splitt";

export const ACTIVITIES: { id: Activity; label: string; icon: string; color: string }[] = [
  { id: "schnee", label: "Schnee", icon: "❄️", color: "#38bdf8" },
  { id: "salz", label: "Salz", icon: "🧂", color: "#e5e7eb" },
  { id: "splitt", label: "Splitt", icon: "🪨", color: "#f59e0b" },
];

const STORAGE_KEY_LAST_ACTIVITIES = "winterdienst_last_activities";

export function activityLabel(id: string): string {
  return ACTIVITIES.find((a) => a.id === id)?.label ?? id;
}

export function formatActivities(activities: string[] | null | undefined): string {
  if (!activities || activities.length === 0) return "";
  return sortActivities(activities).map(activityLabel).join(", ");
}

// Keep a stable order (Schnee, Salz, Splitt) regardless of click order
export function sortActivities<T extends string>(activities: T[]): T[] {
  const order = ACTIVITIES.map((a) => a.id as string);
  return [...activities].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

// Last used selection is remembered per device, so workers don't have to
// tap the same buttons again for every street during one run.
export function loadLastActivities(): Activity[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_LAST_ACTIVITIES);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = ACTIVITIES.map((a) => a.id as string);
    return parsed.filter((v): v is Activity => typeof v === "string" && valid.includes(v));
  } catch {
    return [];
  }
}

export function saveLastActivities(activities: Activity[]): void {
  try {
    localStorage.setItem(STORAGE_KEY_LAST_ACTIVITIES, JSON.stringify(activities));
  } catch {
    // ignore (private mode / storage full)
  }
}
