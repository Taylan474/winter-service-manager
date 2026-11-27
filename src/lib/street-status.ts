import { supabase } from "./supabase";
import { toLocalDateString } from "./date-utils";
import { safeWrite } from "./safe-write";

export type StreetStatus = "offen" | "auf_dem_weg" | "erledigt";

// Local calendar day "YYYY-MM-DD" (same as the rest of the app)
export function toDateString(date: Date): string {
  return toLocalDateString(date);
}

// Mark one or more streets as "erledigt" after the TeamCompletionModal created
// the work logs. Writes daily_street_status and the current round entry.
export async function markStreetsDone(
  streetTimes: Map<string, { startTime: string; endTime: string }>,
  date: string,
  userIds: string[],
  currentUserId: string
): Promise<void> {
  const streetIds = Array.from(streetTimes.keys());
  if (streetIds.length === 0) return;

  // Current round per street (defaults to 1)
  const { data: existing } = await supabase
    .from("daily_street_status")
    .select("street_id, current_round")
    .eq("date", date)
    .in("street_id", streetIds);

  const roundByStreet = new Map<string, number>();
  (existing ?? []).forEach((row) => roundByStreet.set(row.street_id, row.current_round ?? 1));

  const now = new Date().toISOString();

  for (const [streetId, times] of streetTimes) {
    const startedAt = new Date(`${date}T${times.startTime}:00`).toISOString();
    const finishedAt = new Date(`${date}T${times.endTime}:00`).toISOString();
    const round = roundByStreet.get(streetId) ?? 1;

    await safeWrite("Erledigt-Status", () => supabase.from("daily_street_status").upsert(
      {
        street_id: streetId,
        date,
        status: "erledigt",
        started_at: startedAt,
        finished_at: finishedAt,
        assigned_users: userIds,
        changed_by: currentUserId,
        current_round: round,
        updated_at: now,
      },
      { onConflict: "street_id,date" }
    ));

    await safeWrite("Erledigt-Status", () => supabase.from("street_status_entries").upsert(
      {
        street_id: streetId,
        date,
        round_number: round,
        status: "erledigt",
        started_at: startedAt,
        finished_at: finishedAt,
        assigned_users: userIds,
        changed_by: currentUserId,
        updated_at: now,
      },
      { onConflict: "street_id,date,round_number" }
    ));
  }
}

// Reset a street back to "offen" for the given day (e.g. "erledigt" pressed by mistake).
// Admins remove ALL work logs of that street/day, workers only their own (RLS enforces this too).
export async function resetStreetToOpen(
  streetId: string,
  date: string,
  currentUserId: string,
  isAdmin: boolean
): Promise<boolean> {
  const { data: existing } = await supabase
    .from("daily_street_status")
    .select("current_round")
    .eq("street_id", streetId)
    .eq("date", date)
    .maybeSingle();
  const round = existing?.current_round ?? 1;
  const now = new Date().toISOString();

  const res = await safeWrite("Zurücksetzen", () =>
    supabase.from("daily_street_status").upsert(
      {
        street_id: streetId,
        date,
        status: "offen",
        started_at: null,
        finished_at: null,
        assigned_users: [],
        changed_by: currentUserId,
        current_round: round,
        updated_at: now,
      },
      { onConflict: "street_id,date" }
    )
  );
  if (res.error) return false;

  await safeWrite("Zurücksetzen", () =>
    supabase
      .from("street_status_entries")
      .update({ status: "offen", started_at: null, finished_at: null, assigned_users: [], changed_by: currentUserId, updated_at: now })
      .eq("street_id", streetId)
      .eq("date", date)
      .eq("round_number", round)
  );

  let del = supabase.from("work_logs").delete().eq("street_id", streetId).eq("date", date);
  if (!isAdmin) del = del.eq("user_id", currentUserId);
  await safeWrite("Arbeitszeit löschen", () => del);
  return true;
}
