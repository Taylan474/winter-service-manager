import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./supabase";
import type { StreetStatus } from "./street-status";

// Status of all streets of one city for one day, loaded ONCE per page
// (instead of one request + one realtime channel per street row).

export interface DayStatus {
  status: StreetStatus;
  assigned_users: string[];
  started_at: string | null;
  finished_at: string | null;
  current_round: number;
}

export interface StatusEntry {
  id: string;
  street_id: string;
  round_number: number;
  status: StreetStatus;
  started_at: string | null;
  finished_at: string | null;
  assigned_users: string[];
}

export interface StreetDay {
  dateString: string;
  currentUserId: string | null;
  users: { id: string; name: string }[];
  statuses: Map<string, DayStatus>;
  history: Map<string, StatusEntry[]>;
  loaded: boolean;
  // Optimistic local update (realtime brings the server state afterwards)
  patchStatus: (streetId: string, patch: Partial<DayStatus>) => void;
  refresh: () => Promise<void>;
}

export const DEFAULT_DAY_STATUS: DayStatus = {
  status: "offen",
  assigned_users: [],
  started_at: null,
  finished_at: null,
  current_round: 1,
};

export const StreetDayContext = createContext<StreetDay | null>(null);

export function useStreetDay(): StreetDay {
  const ctx = useContext(StreetDayContext);
  if (!ctx) throw new Error("useStreetDay must be used inside StreetDayContext.Provider");
  return ctx;
}

// PostgREST URLs get too long with hundreds of ids in one .in() filter
const ID_CHUNK = 100;

type Row = Record<string, unknown>;

function toDayStatus(row: Row): DayStatus {
  return {
    status: (row.status as StreetStatus) ?? "offen",
    assigned_users: (row.assigned_users as string[] | null) ?? [],
    started_at: (row.started_at as string | null) ?? null,
    finished_at: (row.finished_at as string | null) ?? null,
    current_round: (row.current_round as number | null) ?? 1,
  };
}

function toEntry(row: Row): StatusEntry {
  return {
    id: row.id as string,
    street_id: row.street_id as string,
    round_number: (row.round_number as number) ?? 1,
    status: (row.status as StreetStatus) ?? "offen",
    started_at: (row.started_at as string | null) ?? null,
    finished_at: (row.finished_at as string | null) ?? null,
    assigned_users: (row.assigned_users as string[] | null) ?? [],
  };
}

function sortEntries(list: StatusEntry[]): StatusEntry[] {
  return [...list].sort((a, b) => a.round_number - b.round_number);
}

async function fetchChunked(table: string, columns: string, ids: string[], date: string): Promise<Row[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK));
  const results = await Promise.all(
    chunks.map((chunk) => supabase.from(table).select(columns).eq("date", date).in("street_id", chunk))
  );
  return results.flatMap((r) => (r.data ?? []) as unknown as Row[]);
}

// Loads statuses + round history for the given streets/day and keeps them
// up to date with ONE realtime channel.
export function useStreetDayData(streetIds: string[], dateString: string) {
  const [statuses, setStatuses] = useState<Map<string, DayStatus>>(new Map());
  const [history, setHistory] = useState<Map<string, StatusEntry[]>>(new Map());
  const [loaded, setLoaded] = useState(false);

  const idsKey = useMemo(() => [...streetIds].sort().join(","), [streetIds]);
  const idSet = useRef<Set<string>>(new Set());
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const ids = idsKey ? idsKey.split(",") : [];
    idSet.current = new Set(ids);
    const myRequest = ++requestId.current;

    if (ids.length === 0) {
      setStatuses(new Map());
      setHistory(new Map());
      setLoaded(true);
      return;
    }

    const [statusRows, entryRows] = await Promise.all([
      fetchChunked("daily_street_status", "street_id, status, assigned_users, started_at, finished_at, current_round", ids, dateString),
      fetchChunked("street_status_entries", "id, street_id, round_number, status, started_at, finished_at, assigned_users", ids, dateString),
    ]);
    // A newer request (other day / other city) already started: drop this result
    if (myRequest !== requestId.current) return;

    setStatuses(new Map(statusRows.map((r) => [r.street_id as string, toDayStatus(r)])));
    const byStreet = new Map<string, StatusEntry[]>();
    entryRows.forEach((r) => {
      const entry = toEntry(r);
      byStreet.set(entry.street_id, [...(byStreet.get(entry.street_id) ?? []), entry]);
    });
    byStreet.forEach((list, key) => byStreet.set(key, sortEntries(list)));
    setHistory(byStreet);
    setLoaded(true);
  }, [idsKey, dateString]);

  // Reload when the day or the street list changes
  useEffect(() => {
    setLoaded(false);
    refresh();
  }, [refresh]);

  // One realtime channel for the whole page
  useEffect(() => {
    const channel = supabase
      .channel(`street-day-${dateString}-${Math.random().toString(36).slice(2, 8)}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "daily_street_status", filter: `date=eq.${dateString}` },
        (payload: { eventType: string; new: Row; old: Row }) => {
          if (payload.eventType === "DELETE") {
            const old = payload.old;
            if (!old?.street_id || (old.date && old.date !== dateString)) return;
            setStatuses((prev) => {
              const next = new Map(prev);
              next.delete(old.street_id as string);
              return next;
            });
            return;
          }
          const row = payload.new;
          if (!row || row.date !== dateString || !idSet.current.has(row.street_id as string)) return;
          setStatuses((prev) => new Map(prev).set(row.street_id as string, toDayStatus(row)));
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "street_status_entries", filter: `date=eq.${dateString}` },
        (payload: { eventType: string; new: Row; old: Row }) => {
          if (payload.eventType === "DELETE") {
            const old = payload.old;
            if (!old?.id) return;
            setHistory((prev) => {
              const next = new Map(prev);
              next.forEach((list, key) => {
                if (list.some((e) => e.id === old.id)) next.set(key, list.filter((e) => e.id !== old.id));
              });
              return next;
            });
            return;
          }
          const row = payload.new;
          if (!row || row.date !== dateString || !idSet.current.has(row.street_id as string)) return;
          const entry = toEntry(row);
          setHistory((prev) => {
            const next = new Map(prev);
            const list = (next.get(entry.street_id) ?? []).filter((e) => e.id !== entry.id);
            next.set(entry.street_id, sortEntries([...list, entry]));
            return next;
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel).catch(console.error);
    };
  }, [dateString]);

  const patchStatus = useCallback((streetId: string, patch: Partial<DayStatus>) => {
    setStatuses((prev) => {
      const next = new Map(prev);
      next.set(streetId, { ...(prev.get(streetId) ?? DEFAULT_DAY_STATUS), ...patch });
      return next;
    });
  }, []);

  return { statuses, history, loaded, refresh, patchStatus };
}
