import { supabase } from "./supabase";
import { toLocalDateString } from "./date-utils";
import { safeWrite } from "./safe-write";

export type StreetStatus = "offen" | "auf_dem_weg" | "erledigt";

// Local calendar day "YYYY-MM-DD" (same as the rest of the app)
export function toDateString(date: Date): string {
  return toLocalDateString(date);
}

// Postgres/PostgREST URLs get too long with hundreds of ids in one .in() filter
const ID_CHUNK = 100;

interface DayStatusRow {
  street_id: string;
  status: StreetStatus;
  current_round: number | null;
  assigned_users: string[] | null;
}

// daily_street_status rows of the given streets for one day (chunked)
export async function fetchDayStatuses(streetIds: string[], date: string): Promise<DayStatusRow[]> {
  const rows: DayStatusRow[] = [];
  for (let i = 0; i < streetIds.length; i += ID_CHUNK) {
    const { data } = await supabase
      .from("daily_street_status")
      .select("street_id, status, current_round, assigned_users")
      .eq("date", date)
      .in("street_id", streetIds.slice(i, i + ID_CHUNK));
    rows.push(...((data ?? []) as DayStatusRow[]));
  }
  return rows;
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

  const roundByStreet = new Map<string, number>();
  (await fetchDayStatuses(streetIds, date)).forEach((row) => roundByStreet.set(row.street_id, row.current_round ?? 1));

  const now = new Date().toISOString();

  await Promise.all(Array.from(streetTimes, async ([streetId, times]) => {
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
  }));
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

// One-tap "abhaken": mark streets as "erledigt" WITHOUT creating work logs.
// Used to show on the map that a place is done; the hours are entered later
// (e.g. "6-9 Uhr for all of Gebiet 3" in "Meine Stunden").
// If a street was "auf dem Weg", its assigned team is kept and merged with `userIds`.
export async function quickMarkDone(
  streetIds: string[],
  date: string,
  userIds: string[],
  currentUserId: string
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (streetIds.length === 0) return result;

  const existing = new Map((await fetchDayStatuses(streetIds, date)).map((r) => [r.street_id, r]));
  const now = new Date().toISOString();
  // Ticking off a past day afterwards: no fake "Fertig" time
  const finishedAt = date === toLocalDateString(new Date()) ? now : null;

  await Promise.all(
    streetIds.map(async (streetId) => {
      const row = existing.get(streetId);
      const round = row?.current_round ?? 1;
      const onTheWay = row?.status === "auf_dem_weg" ? row.assigned_users ?? [] : [];
      const team = Array.from(new Set([...userIds, ...onTheWay]));
      result.set(streetId, team);

      // started_at is not sent, so a start time from "auf dem Weg" is kept
      await safeWrite("Abhaken", () => supabase.from("daily_street_status").upsert(
        {
          street_id: streetId,
          date,
          status: "erledigt",
          finished_at: finishedAt,
          assigned_users: team,
          changed_by: currentUserId,
          current_round: round,
          updated_at: now,
        },
        { onConflict: "street_id,date" }
      ));

      await safeWrite("Abhaken", () => supabase.from("street_status_entries").upsert(
        {
          street_id: streetId,
          date,
          round_number: round,
          status: "erledigt",
          finished_at: finishedAt,
          assigned_users: team,
          changed_by: currentUserId,
          updated_at: now,
        },
        { onConflict: "street_id,date,round_number" }
      ));
    })
  );
  return result;
}

// Start a new round ("Neue Runde", e.g. it snowed again) for many streets at once.
// Only streets that are currently "erledigt" get a new round; open streets are
// already open and streets "auf dem Weg" are being worked on right now.
// Returns the ids of the streets that got a new round.
export async function startNewRounds(
  streetIds: string[],
  date: string,
  currentUserId: string
): Promise<string[]> {
  if (streetIds.length === 0) return [];
  const done = (await fetchDayStatuses(streetIds, date)).filter((r) => r.status === "erledigt");
  const now = new Date().toISOString();

  await Promise.all(
    done.map(async (row) => {
      const nextRound = (row.current_round ?? 1) + 1;

      await safeWrite("Neue Runde", () => supabase.from("street_status_entries").upsert(
        {
          street_id: row.street_id,
          date,
          round_number: nextRound,
          status: "offen",
          started_at: null,
          finished_at: null,
          assigned_users: [],
          changed_by: currentUserId,
          updated_at: now,
        },
        { onConflict: "street_id,date,round_number" }
      ));

      await safeWrite("Neue Runde", () => supabase
        .from("daily_street_status")
        .update({
          status: "offen",
          current_round: nextRound,
          total_rounds: nextRound,
          started_at: null,
          finished_at: null,
          assigned_users: [],
          changed_by: currentUserId,
          updated_at: now,
        })
        .eq("street_id", row.street_id)
        .eq("date", date));
    })
  );
  return done.map((r) => r.street_id);
}

// Undo a "Neue Runde" that was started by mistake: back to the previous round
// (e.g. "erledigt" with its times and team). Only works while the new round is
// still "offen" (checked in the DB function, migration 006).
// Returns the error message, or null on success.
export async function undoNewRound(streetId: string, date: string): Promise<string | null> {
  const { error } = await supabase.rpc("undo_new_round", { p_street_id: streetId, p_date: date });
  return error ? error.message : null;
}

// Undo "Neue Runde" for many streets at once (whole Gebiet / city / selection).
// Returns the ids that went back and the number that could not be undone.
export async function undoNewRounds(
  streetIds: string[],
  date: string
): Promise<{ undone: string[]; failed: number }> {
  const results = await Promise.all(
    streetIds.map(async (id) => ({ id, err: await undoNewRound(id, date) }))
  );
  return {
    undone: results.filter((r) => !r.err).map((r) => r.id),
    failed: results.filter((r) => r.err).length,
  };
}
