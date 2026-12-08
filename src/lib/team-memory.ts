// Remembers "who am I working with today" per device, so workers don't have
// to pick their coworkers again for every street during one run.
// The team is only valid for the day it was saved; the next day starts with "only me".

const STORAGE_KEY_TEAM = "winterdienst_team";

interface StoredTeam {
  date: string; // YYYY-MM-DD
  userIds: string[];
}

// Team for the given day. Always contains the current user (first).
export function loadTeam(date: string, currentUserId: string): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_TEAM);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredTeam;
      if (parsed?.date === date && Array.isArray(parsed.userIds)) {
        const ids = parsed.userIds.filter((id): id is string => typeof id === "string" && id !== currentUserId);
        return [currentUserId, ...ids];
      }
    }
  } catch {
    // ignore invalid data
  }
  return [currentUserId];
}

export function saveTeam(date: string, userIds: string[]): void {
  try {
    const value: StoredTeam = { date, userIds: Array.from(new Set(userIds)) };
    localStorage.setItem(STORAGE_KEY_TEAM, JSON.stringify(value));
  } catch {
    // ignore (private mode / storage full)
  }
}
