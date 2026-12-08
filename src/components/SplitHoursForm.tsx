import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabase";
import TouchTimePicker from "./TouchTimePicker";
import ActivityPicker from "./ActivityPicker";
import { loadLastActivities, saveLastActivities, type Activity } from "../lib/activities";
import { loadTeam, saveTeam } from "../lib/team-memory";
import { markStreetsDone } from "../lib/street-status";
import { splitTimeRange, timeToMinutes } from "../lib/time-split";
import { safeWrite } from "../lib/safe-write";
import { toLocalDateString } from "../lib/date-utils";

interface SplitHoursFormProps {
  userId: string;
  date: Date;
  cities: { id: string; name: string }[];
  initialCityId: string;
  onCityChange: (cityId: string) => void;
  onSaved: () => void;
  showAlert: (title: string, message: string, type: "error" | "warning" | "success" | "info") => void;
}

interface SplitStreet {
  id: string;
  name: string;
  area_id: string | null;
}

const UNASSIGNED_AREA = "__none__";

// "Meine Stunden" for a whole run: one time range (e.g. 06:00-09:00) for many
// streets or whole Gebiete. The time is divided evenly across the streets
// (back-to-back slots), work logs are created for the whole team and the
// streets can be marked as "erledigt" in the same step.
export default function SplitHoursForm({
  userId,
  date,
  cities,
  initialCityId,
  onCityChange,
  onSaved,
  showAlert,
}: SplitHoursFormProps) {
  const dateString = toLocalDateString(date);

  const [cityId, setCityId] = useState(initialCityId);
  const [areas, setAreas] = useState<{ id: string; name: string }[]>([]);
  const [streets, setStreets] = useState<SplitStreet[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openAreas, setOpenAreas] = useState<Set<string>>(new Set());
  // Streets I ticked as done today (status erledigt, I'm in the team)
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  // Streets I already have work logs for on this day
  const [logged, setLogged] = useState<Set<string>>(new Set());
  // Streets where a "Neue Runde" was started and that are open again
  const [reopened, setReopened] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);

  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [activities, setActivities] = useState<Activity[]>(() => loadLastActivities());
  const [notes, setNotes] = useState("");
  const [markDone, setMarkDone] = useState(true);

  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [team, setTeam] = useState<string[]>(() => loadTeam(dateString, userId));
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    supabase
      .from("users")
      .select("id, name")
      .neq("role", "gast")
      .order("name")
      .then(({ data }) => setUsers(data ?? []));
  }, []);

  // New day -> team remembered for that day
  useEffect(() => {
    setTeam(loadTeam(dateString, userId));
  }, [dateString, userId]);

  // Streets + areas of the city, plus what I already ticked / logged on this day
  const loadCity = useCallback(async () => {
    if (!cityId) {
      setAreas([]);
      setStreets([]);
      setSelected(new Set());
      return;
    }
    setIsLoading(true);
    const { data: areaData } = await supabase.from("areas").select("id, name").eq("city_id", cityId).order("name");
    const areaIds = (areaData ?? []).map((a) => a.id);
    let query = supabase.from("streets").select("id, name, area_id");
    query = areaIds.length > 0
      ? query.or(`city_id.eq.${cityId},area_id.in.(${areaIds.join(",")})`)
      : query.eq("city_id", cityId);
    const { data: streetData } = await query.order("name");
    const cityStreets = (streetData ?? []) as SplitStreet[];

    const [{ data: statusData }, { data: logData }, { data: roundData }] = await Promise.all([
      supabase
        .from("daily_street_status")
        .select("street_id")
        .eq("date", dateString)
        .eq("status", "erledigt")
        .contains("assigned_users", [userId]),
      supabase.from("work_logs").select("street_id").eq("date", dateString).eq("user_id", userId),
      supabase
        .from("daily_street_status")
        .select("street_id")
        .eq("date", dateString)
        .gt("current_round", 1)
        .neq("status", "erledigt"),
    ]);

    const cityIds = new Set(cityStreets.map((s) => s.id));
    const tickedIds = new Set((statusData ?? []).map((r) => r.street_id).filter((id) => cityIds.has(id)));
    const loggedIds = new Set((logData ?? []).map((r) => r.street_id).filter((id): id is string => !!id));

    setAreas((areaData ?? []).map((a) => ({ id: a.id, name: (a.name ?? "").trim() })));
    setStreets(cityStreets);
    setTicked(tickedIds);
    setLogged(loggedIds);
    setReopened(new Set((roundData ?? []).map((r) => r.street_id).filter((id) => cityIds.has(id))));
    // Preselect: ticked today but no hours yet
    const preselect = new Set([...tickedIds].filter((id) => !loggedIds.has(id)));
    setSelected(preselect);
    // Open the Gebiete that contain preselected streets
    setOpenAreas(new Set(cityStreets.filter((s) => preselect.has(s.id)).map((s) => s.area_id ?? UNASSIGNED_AREA)));
    setIsLoading(false);
  }, [cityId, dateString, userId]);

  useEffect(() => {
    loadCity();
  }, [loadCity]);

  // Streets grouped by Gebiet, in the personal order from the city view (if set), otherwise A-Z
  const groups = useMemo(() => {
    let order = new Map<string, number>();
    try {
      const saved = localStorage.getItem(`streetOrder_${userId}_${cityId}`);
      if (saved) order = new Map(Object.entries(JSON.parse(saved) as Record<string, number>));
    } catch {
      // ignore invalid data
    }
    const sortStreets = (list: SplitStreet[]) =>
      [...list].sort((a, b) => {
        const oa = order.get(a.id) ?? 999999;
        const ob = order.get(b.id) ?? 999999;
        return oa !== ob ? oa - ob : a.name.localeCompare(b.name, "de");
      });

    const result = [...areas]
      .sort((a, b) => a.name.localeCompare(b.name, "de"))
      .map((a) => ({ id: a.id, name: a.name, streets: sortStreets(streets.filter((s) => s.area_id === a.id)) }));
    const known = new Set(areas.map((a) => a.id));
    const rest = streets.filter((s) => !s.area_id || !known.has(s.area_id));
    if (rest.length > 0) result.push({ id: UNASSIGNED_AREA, name: "Ohne Gebiet", streets: sortStreets(rest) });
    return result.filter((g) => g.streets.length > 0);
  }, [areas, streets, userId, cityId]);

  // Selected streets in display order (= order of the time slots)
  const orderedSelection = useMemo(
    () => groups.flatMap((g) => g.streets).filter((s) => selected.has(s.id)),
    [groups, selected]
  );

  const slots = useMemo(
    () => splitTimeRange(startTime, endTime, orderedSelection.length),
    [startTime, endTime, orderedSelection.length]
  );

  const totalMinutes = startTime && endTime ? timeToMinutes(endTime) - timeToMinutes(startTime) : 0;
  const alreadyLogged = orderedSelection.filter((s) => logged.has(s.id)).length;
  const reopenedSelected = orderedSelection.filter((s) => reopened.has(s.id)).length;
  const unloggedTicked = [...ticked].filter((id) => !logged.has(id));

  const toggleStreet = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleArea = (ids: string[]) =>
    setSelected((prev) => {
      const next = new Set(prev);
      const all = ids.every((id) => next.has(id));
      ids.forEach((id) => (all ? next.delete(id) : next.add(id)));
      return next;
    });

  const toggleOpen = (areaId: string) =>
    setOpenAreas((prev) => {
      const next = new Set(prev);
      if (next.has(areaId)) next.delete(areaId);
      else next.add(areaId);
      return next;
    });

  const toggleUser = (id: string) => {
    if (id === userId) return;
    setTeam((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const formatDuration = (mins: number) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? `${h}h${m > 0 ? ` ${m}min` : ""}` : `${m} min`;
  };

  const perStreetLabel = () => {
    if (!slots || slots.length === 0) return "";
    const min = slots[slots.length - 1].minutes;
    const max = slots[0].minutes;
    return min === max ? `je ${min} min` : `je ${min}–${max} min`;
  };

  const save = async () => {
    if (!cityId) {
      showAlert("Fehlende Eingabe", "Bitte wähle eine Stadt aus!", "warning");
      return;
    }
    if (orderedSelection.length === 0) {
      showAlert("Fehlende Eingabe", "Bitte wähle mindestens eine Straße oder ein Gebiet aus!", "warning");
      return;
    }
    if (!startTime || !endTime) {
      showAlert("Fehlende Eingabe", "Bitte Start- und Endzeit eingeben!", "warning");
      return;
    }
    if (endTime <= startTime) {
      showAlert("Ungültige Zeit", "Endzeit muss nach Startzeit liegen!", "warning");
      return;
    }
    if (!slots) {
      showAlert(
        "Zu wenig Zeit",
        `${orderedSelection.length} Straßen in ${totalMinutes} Minuten – das ist weniger als 1 Minute pro Straße.`,
        "warning"
      );
      return;
    }

    setIsSaving(true);
    saveLastActivities(activities);
    saveTeam(dateString, team);
    const note = notes.trim() || `Zeit aufgeteilt: ${startTime}–${endTime}, ${orderedSelection.length} Straßen`;

    let failed = 0;
    const CONCURRENCY = 8;
    for (let i = 0; i < orderedSelection.length; i += CONCURRENCY) {
      await Promise.all(
        orderedSelection.slice(i, i + CONCURRENCY).map(async (street, j) => {
          const slot = slots[i + j];
          const { error: rpcError } = await supabase.rpc("create_team_work_logs", {
            p_street_id: street.id,
            p_date: dateString,
            p_start_time: slot.startTime,
            p_end_time: slot.endTime,
            p_user_ids: team,
            p_notes: note,
            p_activities: activities,
          });
          if (!rpcError) return;
          console.warn("RPC failed, falling back to single insert:", rpcError.message);
          // Fallback: insert for the current user only
          const res = await safeWrite(`Arbeitszeit für ${street.name}`, () =>
            supabase.from("work_logs").insert({
              user_id: userId,
              street_id: street.id,
              date: dateString,
              start_time: slot.startTime,
              end_time: slot.endTime,
              notes: note,
              activities,
            })
          );
          if (res.error) failed++;
        })
      );
    }

    if (markDone) {
      const times = new Map(orderedSelection.map((s, i) => [s.id, { startTime: slots[i].startTime, endTime: slots[i].endTime }]));
      await markStreetsDone(times, dateString, team, userId);
    }

    setIsSaving(false);

    if (failed > 0) {
      showAlert("Teilweise gespeichert", `${failed} von ${orderedSelection.length} Einträgen konnten nicht gespeichert werden.`, "error");
    } else {
      showAlert(
        "Gespeichert!",
        `${orderedSelection.length} Einträge (${perStreetLabel()})${team.length > 1 ? ` für ${team.length} Mitarbeiter` : ""} gespeichert.`,
        "success"
      );
    }

    // Continue with the next run: end time becomes the next start time
    setStartTime(endTime);
    setEndTime("");
    setNotes("");
    await loadCity();
    onSaved();
  };

  return (
    <>
      <div className="entry-form-grid">
        {/* Streets / Gebiete */}
        <div className="form-card full-width">
          <div className="form-card-header">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
              <circle cx="12" cy="10" r="3" />
            </svg>
            Straßen & Gebiete
            {orderedSelection.length > 0 && <span className="split-count">{orderedSelection.length} ausgewählt</span>}
          </div>
          <div className="form-card-body">
            <div className="form-field-inline">
              <label>Stadt</label>
              <select
                value={cityId}
                onChange={(e) => {
                  setCityId(e.target.value);
                  onCityChange(e.target.value);
                }}
              >
                <option value="">Stadt wählen...</option>
                {cities.map((c) => (
                  <option key={c.id} value={c.id}>{c.name?.trim()}</option>
                ))}
              </select>
            </div>

            {cityId && (
              <div className="split-toolbar">
                {unloggedTicked.length > 0 && (
                  <button
                    type="button"
                    className="quick-action-btn"
                    onClick={() => setSelected(new Set(unloggedTicked))}
                  >
                    ✓ Abgehakte ohne Stunden ({unloggedTicked.length})
                  </button>
                )}
                {selected.size > 0 && (
                  <button type="button" className="quick-action-btn" onClick={() => setSelected(new Set())}>
                    Auswahl leeren
                  </button>
                )}
              </div>
            )}

            {isLoading && <div className="split-hint">Lade Straßen...</div>}

            {!isLoading && cityId && (
              <div className="split-areas">
                {groups.map((g) => {
                  const ids = g.streets.map((s) => s.id);
                  const count = ids.filter((id) => selected.has(id)).length;
                  const all = count === ids.length;
                  const isOpen = openAreas.has(g.id);
                  return (
                    <div key={g.id} className={`split-area ${count > 0 ? "has-selection" : ""}`}>
                      <div className="split-area-header">
                        <button
                          type="button"
                          className={`split-check ${all ? "checked" : count > 0 ? "partial" : ""}`}
                          onClick={() => toggleArea(ids)}
                          aria-label={`${g.name} ${all ? "abwählen" : "komplett wählen"}`}
                        >
                          {all ? "✓" : count > 0 ? "–" : ""}
                        </button>
                        <button type="button" className="split-area-name" onClick={() => toggleOpen(g.id)}>
                          <span>{g.name}</span>
                          <small>
                            {count}/{ids.length} {isOpen ? "▲" : "▼"}
                          </small>
                        </button>
                      </div>
                      {isOpen && (
                        <div className="split-streets">
                          {g.streets.map((s) => (
                            <label key={s.id} className={`split-street ${selected.has(s.id) ? "selected" : ""}`}>
                              <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggleStreet(s.id)} />
                              <span className="split-street-name">{s.name}</span>
                              {ticked.has(s.id) && <span className="split-badge done">✓ abgehakt</span>}
                              {logged.has(s.id) && <span className="split-badge logged">⏱ hat Stunden</span>}
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {groups.length === 0 && <div className="split-hint">Keine Straßen in dieser Stadt.</div>}
              </div>
            )}
          </div>
        </div>

        {/* Time range */}
        <div className="form-card">
          <div className="form-card-header">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
            Gesamte Arbeitszeit
          </div>
          <div className="form-card-body time-inputs">
            <div className="time-field">
              <span className="time-label">Von</span>
              <TouchTimePicker value={startTime} onChange={setStartTime} label="Startzeit" />
            </div>
            <div className="time-separator">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="5" y1="12" x2="19" y2="12" />
                <polyline points="12 5 19 12 12 19" />
              </svg>
            </div>
            <div className="time-field">
              <span className="time-label">Bis</span>
              <TouchTimePicker value={endTime} onChange={setEndTime} label="Endzeit" />
            </div>
          </div>
          {totalMinutes > 0 && orderedSelection.length > 0 && (
            <div className={`split-preview ${slots ? "" : "error"}`}>
              {slots ? (
                <>
                  <strong>{formatDuration(totalMinutes)}</strong> ÷ {orderedSelection.length} Straßen ={" "}
                  <strong>{perStreetLabel()}</strong>
                  <div className="split-preview-range">
                    {orderedSelection[0].name} {slots[0].startTime}–{slots[0].endTime}
                    {orderedSelection.length > 1 && (
                      <> … {orderedSelection[orderedSelection.length - 1].name} {slots[slots.length - 1].startTime}–{slots[slots.length - 1].endTime}</>
                    )}
                  </div>
                </>
              ) : (
                <>Weniger als 1 Minute pro Straße – bitte Zeitraum verlängern.</>
              )}
            </div>
          )}
          {alreadyLogged > 0 && (
            <div className="split-preview warning">
              ⚠ {alreadyLogged} der ausgewählten Straßen haben heute schon Stunden von dir – sie würden doppelt gezählt.
            </div>
          )}
        </div>

        {/* Team */}
        <div className="form-card">
          <div className="form-card-header">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
            Wer war dabei?
          </div>
          <div className="form-card-body">
            <div className="split-users">
              {users.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  className={`split-user ${team.includes(u.id) ? "selected" : ""}`}
                  onClick={() => toggleUser(u.id)}
                  disabled={u.id === userId}
                >
                  {team.includes(u.id) && "✓ "}
                  {u.name}
                  {u.id === userId && " (Du)"}
                </button>
              ))}
            </div>
            <label className="split-option">
              <input type="checkbox" checked={markDone} onChange={(e) => setMarkDone(e.target.checked)} />
              Straßen als erledigt markieren (Karte & Straßenliste)
            </label>
            {markDone && reopenedSelected > 0 && (
              <div className="split-preview warning split-round-warning">
                ⚠ {reopenedSelected} der ausgewählten Straßen sind in einer neuen Runde wieder offen. Sie würden als
                erledigt markiert. Trägst du Stunden einer früheren Runde nach, nimm den Haken oben raus.
              </div>
            )}
          </div>
        </div>

        {/* Activities */}
        <div className="form-card full-width">
          <div className="form-card-header">Was wurde gemacht?</div>
          <div className="form-card-body">
            <ActivityPicker value={activities} onChange={setActivities} />
          </div>
        </div>

        {/* Notes */}
        <div className="form-card full-width">
          <div className="form-card-header">Notizen (optional)</div>
          <div className="form-card-body">
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="z.B. besondere Vorkommnisse..."
              rows={2}
            />
          </div>
        </div>
      </div>

      <div className="quick-actions">
        <button onClick={save} className="add-btn primary-action" disabled={isSaving}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <polyline points="20 6 9 17 4 12" />
          </svg>
          {isSaving
            ? "Speichern..."
            : orderedSelection.length > 0
              ? `${orderedSelection.length} Einträge speichern`
              : "Einträge speichern"}
        </button>
      </div>
    </>
  );
}
