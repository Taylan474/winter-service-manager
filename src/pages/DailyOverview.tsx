import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import jsPDF from "jspdf";
import { deliverPdf } from "../lib/pdf-share";
import autoTable from "jspdf-autotable";
import { supabase } from "../lib/supabase";
import { toLocalDateString } from "../lib/date-utils";
import { formatActivities } from "../lib/activities";
import { COMPANY_CONFIG } from "../lib/company-config";
import type { StreetStatus } from "../lib/street-status";
import "../styles/daily-overview.css";

type UserRole = "admin" | "mitarbeiter" | null;

interface Props {
  role: UserRole;
}

interface PlaceRow {
  id: string;
  name: string;
  city: string;
  area: string;
  status: StreetStatus;
  who: string[];
  from: string | null;
  to: string | null;
  minutes: number;
  activities: string[];
}

interface WorkerRow {
  id: string;
  name: string;
  minutes: number;
  places: number;
  first: string | null;
  last: string | null;
}

const STATUS_LABEL: Record<StreetStatus, string> = { offen: "Offen", auf_dem_weg: "Unterwegs", erledigt: "Erledigt" };

function minutesBetween(start: string, end: string): number {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let d = eh * 60 + em - (sh * 60 + sm);
  if (d < 0) d += 24 * 60;
  return d;
}

function fmtDuration(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h}h ${m}min` : `${m}min`;
}

function fmtClock(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso.endsWith("Z") || iso.includes("+") ? iso : iso + "Z");
  return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

const hhmm = (t: string | null) => (t ? t.slice(0, 5) : null);

// Admin daily overview: what was done today, by whom, how long - plus PDF export (e.g. as proof for customers)
export default function DailyOverview({ role }: Props) {
  const navigate = useNavigate();
  const [date, setDate] = useState(() => toLocalDateString(new Date()));
  const [loading, setLoading] = useState(true);
  const [places, setPlaces] = useState<PlaceRow[]>([]);
  const [workers, setWorkers] = useState<WorkerRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [citiesRes, areasRes, streetsRes, statusRes, logsRes, usersRes] = await Promise.all([
      supabase.from("cities").select("id, name"),
      supabase.from("areas").select("id, name, city_id"),
      supabase.from("streets").select("id, name, area_id, city_id"),
      supabase.from("daily_street_status").select("street_id, status, assigned_users, started_at, finished_at").eq("date", date),
      supabase.from("work_logs").select("user_id, street_id, start_time, end_time, activities").eq("date", date),
      supabase.from("users").select("id, name"),
    ]);
    const firstError = [citiesRes, areasRes, streetsRes, statusRes, logsRes, usersRes].find((r) => r.error)?.error;
    if (firstError) {
      setError("Daten konnten nicht geladen werden: " + firstError.message);
      setLoading(false);
      return;
    }

    const cityName = new Map((citiesRes.data ?? []).map((c) => [c.id, (c.name ?? "").trim()]));
    const areaById = new Map((areasRes.data ?? []).map((a) => [a.id, a]));
    const userName = new Map((usersRes.data ?? []).map((u) => [u.id, (u.name ?? "").trim()]));
    const statusByStreet = new Map((statusRes.data ?? []).map((s) => [s.street_id, s]));
    const logs = logsRes.data ?? [];

    const logsByStreet = new Map<string, typeof logs>();
    logs.forEach((l) => {
      if (!l.street_id) return;
      if (!logsByStreet.has(l.street_id)) logsByStreet.set(l.street_id, []);
      logsByStreet.get(l.street_id)!.push(l);
    });

    const rows: PlaceRow[] = (streetsRes.data ?? []).map((s) => {
      const area = s.area_id ? areaById.get(s.area_id) : undefined;
      const cityId = s.city_id ?? area?.city_id;
      const st = statusByStreet.get(s.id);
      const sLogs = logsByStreet.get(s.id) ?? [];
      const whoIds = new Set<string>([...(st?.assigned_users ?? []), ...sLogs.map((l) => l.user_id).filter(Boolean)]);
      const starts = sLogs.map((l) => l.start_time).filter(Boolean).sort();
      const ends = sLogs.map((l) => l.end_time).filter(Boolean).sort();
      const acts = new Set<string>();
      sLogs.forEach((l) => (l.activities ?? []).forEach((a: string) => acts.add(a)));
      return {
        id: s.id,
        name: s.name,
        city: (cityId && cityName.get(cityId)) || "-",
        area: (area?.name ?? "").trim(),
        status: (st?.status as StreetStatus) ?? "offen",
        who: Array.from(whoIds).map((id) => userName.get(id) ?? "?"),
        from: hhmm(starts[0] ?? null) ?? fmtClock(st?.started_at ?? null),
        to: hhmm(ends[ends.length - 1] ?? null) ?? fmtClock(st?.finished_at ?? null),
        minutes: sLogs.reduce((sum, l) => sum + (l.start_time && l.end_time ? minutesBetween(l.start_time, l.end_time) : 0), 0),
        activities: Array.from(acts),
      };
    });
    rows.sort((a, b) => a.city.localeCompare(b.city, "de") || a.name.localeCompare(b.name, "de"));

    const byWorker = new Map<string, WorkerRow>();
    logs.forEach((l) => {
      if (!l.user_id) return;
      const w = byWorker.get(l.user_id) ?? { id: l.user_id, name: userName.get(l.user_id) ?? "?", minutes: 0, places: 0, first: null, last: null };
      w.minutes += l.start_time && l.end_time ? minutesBetween(l.start_time, l.end_time) : 0;
      w.places += 1;
      const s = hhmm(l.start_time);
      const e = hhmm(l.end_time);
      if (s && (!w.first || s < w.first)) w.first = s;
      if (e && (!w.last || e > w.last)) w.last = e;
      byWorker.set(l.user_id, w);
    });

    setPlaces(rows);
    setWorkers(Array.from(byWorker.values()).sort((a, b) => b.minutes - a.minutes));
    setLoading(false);
  }, [date]);

  useEffect(() => {
    load();
  }, [load]);

  const totals = useMemo(() => {
    const t = { offen: 0, auf_dem_weg: 0, erledigt: 0, minutes: 0 };
    places.forEach((p) => t[p.status]++);
    workers.forEach((w) => (t.minutes += w.minutes));
    return t;
  }, [places, workers]);

  const cities = useMemo(() => Array.from(new Set(places.map((p) => p.city))), [places]);

  const shiftDay = (days: number) => {
    const [y, m, d] = date.split("-").map(Number);
    setDate(toLocalDateString(new Date(y, m - 1, d + days)));
  };

  const dateLabel = useMemo(() => {
    const [y, m, d] = date.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("de-DE", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" });
  }, [date]);

  const exportPdf = () => {
    const doc = new jsPDF();
    const margin = 14;
    doc.setFontSize(16);
    doc.setFont("helvetica", "bold");
    doc.text(`${COMPANY_CONFIG.serviceName} – Tagesübersicht`, margin, 18);
    doc.setFontSize(11);
    doc.setFont("helvetica", "normal");
    doc.text(`${COMPANY_CONFIG.name} · ${dateLabel}`, margin, 25);
    doc.text(
      `Erledigt: ${totals.erledigt} / ${places.length}   ·   Offen: ${totals.offen + totals.auf_dem_weg}   ·   Arbeitszeit gesamt: ${fmtDuration(totals.minutes)}`,
      margin,
      32
    );

    autoTable(doc, {
      startY: 38,
      head: [["Stadt", "Ort", "Status", "Von", "Bis", "Wer", "Tätigkeit"]],
      body: places.map((p) => [p.city, p.name, STATUS_LABEL[p.status], p.from ?? "-", p.to ?? "-", p.who.join(", ") || "-", formatActivities(p.activities) || "-"]),
      styles: { fontSize: 8, cellPadding: 1.5 },
      headStyles: { fillColor: [37, 99, 235] },
      columnStyles: { 1: { cellWidth: 55 } },
      didParseCell: (data) => {
        if (data.section === "body" && data.column.index === 2) {
          const v = String(data.cell.raw);
          if (v === "Offen") data.cell.styles.textColor = [200, 30, 30];
          if (v === "Erledigt") data.cell.styles.textColor = [5, 120, 85];
        }
      },
      margin: { left: margin, right: margin },
    });

    if (workers.length > 0) {
      autoTable(doc, {
        startY: doc.lastAutoTable.finalY + 8,
        head: [["Mitarbeiter", "Einträge", "Erster Start", "Letztes Ende", "Arbeitszeit"]],
        body: workers.map((w) => [w.name, String(w.places), w.first ?? "-", w.last ?? "-", fmtDuration(w.minutes)]),
        styles: { fontSize: 9 },
        headStyles: { fillColor: [55, 65, 81] },
        margin: { left: margin, right: margin },
      });
    }

    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text(`Erstellt am ${new Date().toLocaleString("de-DE")} · Seite ${i}/${pages}`, margin, doc.internal.pageSize.getHeight() - 8);
    }
    // Share sheet on phones (works in the installed app), download elsewhere
    void deliverPdf(doc, `Tagesuebersicht_${date}.pdf`, `Tagesübersicht ${date}`);
  };

  if (role !== "admin") {
    return (
      <div className="overview-page">
        <p>Nur für Admins.</p>
        <button className="ov-btn" onClick={() => navigate("/")}>Zurück</button>
      </div>
    );
  }

  const openPlaces = places.filter((p) => p.status !== "erledigt");

  return (
    <div className="overview-page">
      <header className="ov-header">
        <button className="ov-btn" onClick={() => navigate("/")} aria-label="Zurück">‹ Zurück</button>
        <h1>Tagesübersicht</h1>
      </header>

      <div className="ov-date">
        <button className="ov-btn" onClick={() => shiftDay(-1)} aria-label="Vorheriger Tag">‹</button>
        <label className="ov-date-input">
          <span>{dateLabel}</span>
          <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </label>
        <button className="ov-btn" onClick={() => shiftDay(1)} aria-label="Nächster Tag">›</button>
      </div>

      {error && <div className="ov-error">{error}</div>}

      {loading ? (
        <div className="ov-loading">Lade…</div>
      ) : (
        <>
          <div className="ov-stats">
            <div className="ov-stat done"><strong>{totals.erledigt}</strong><span>von {places.length} erledigt</span></div>
            <div className="ov-stat open"><strong>{totals.offen}</strong><span>offen</span></div>
            <div className="ov-stat way"><strong>{totals.auf_dem_weg}</strong><span>unterwegs</span></div>
            <div className="ov-stat time"><strong>{fmtDuration(totals.minutes)}</strong><span>Arbeitszeit</span></div>
          </div>

          <button className="ov-btn primary ov-pdf" onClick={exportPdf}>📄 Als PDF speichern</button>

          {openPlaces.length > 0 && totals.erledigt > 0 && (
            <section className="ov-section">
              <h2>Noch offen ({openPlaces.length})</h2>
              <div className="ov-chips">
                {openPlaces.map((p) => (
                  <span key={p.id} className={`ov-chip ${p.status}`}>{p.name}</span>
                ))}
              </div>
            </section>
          )}

          <section className="ov-section">
            <h2>Mitarbeiter</h2>
            {workers.length === 0 ? (
              <p className="ov-empty">Keine Arbeitszeiten an diesem Tag.</p>
            ) : (
              <div className="ov-workers">
                {workers.map((w) => (
                  <div key={w.id} className="ov-worker">
                    <div className="ov-worker-name">{w.name}</div>
                    <div className="ov-worker-meta">
                      {w.first} – {w.last} · {w.places} Einträge
                    </div>
                    <div className="ov-worker-time">{fmtDuration(w.minutes)}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {cities.map((city) => {
            const list = places.filter((p) => p.city === city);
            const done = list.filter((p) => p.status === "erledigt").length;
            return (
              <section key={city} className="ov-section">
                <h2>
                  {city} <small>{done}/{list.length}</small>
                </h2>
                <div className="ov-places">
                  {list.map((p) => (
                    <div key={p.id} className={`ov-place ${p.status}`}>
                      <div className="ov-place-top">
                        <span className="ov-place-name">{p.name}</span>
                        <span className={`ov-pill ${p.status}`}>{STATUS_LABEL[p.status]}</span>
                      </div>
                      {p.status !== "offen" && (
                        <div className="ov-place-meta">
                          {p.from && <>{p.from}{p.to ? ` – ${p.to}` : ""} · </>}
                          {p.who.join(", ") || "-"}
                          {p.activities.length > 0 && <> · {formatActivities(p.activities)}</>}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
