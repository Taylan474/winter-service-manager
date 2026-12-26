// Work hours PDF (Arbeitsstunden) built with jsPDF.
// Several detail levels, so the same data can be exported as a simple
// timesheet (only days + hours), per Gebiet, or with every street.
import jsPDF from "jspdf";
import autoTable, { type RowInput } from "jspdf-autotable";
import { COMPANY_CONFIG } from "./company-config";
import { formatActivities } from "./activities";

export type HoursPdfLevel = "days" | "areas" | "detail" | "areaSummary";

export interface HoursPdfOptions {
  level: HoursPdfLevel;
  showActivities: boolean;
  showNotes: boolean; // only used for "detail"
  showSignature: boolean;
}

export const DEFAULT_HOURS_PDF_OPTIONS: HoursPdfOptions = {
  level: "detail",
  showActivities: true,
  showNotes: true,
  showSignature: false,
};

export const HOURS_PDF_LEVELS: { id: HoursPdfLevel; label: string; description: string }[] = [
  {
    id: "days",
    label: "Nur Tage",
    description: "Eine Zeile pro Tag mit Beginn, Ende und Stunden. Ideal als Stundenzettel.",
  },
  {
    id: "areas",
    label: "Tage + Gebiete",
    description: "Pro Tag, in welchen Gebieten gearbeitet wurde und wie lange. Ohne einzelne Straßen.",
  },
  {
    id: "detail",
    label: "Ausführlich",
    description: "Jede Straße mit Uhrzeit, Dauer und Tätigkeit (wie bisher).",
  },
  {
    id: "areaSummary",
    label: "Summe pro Gebiet",
    description: "Gesamtstunden je Gebiet für den ganzen Zeitraum. Gut zum Abrechnen.",
  },
];

export interface HoursPdfLog {
  date: string; // YYYY-MM-DD
  start_time: string; // HH:MM or HH:MM:SS
  end_time: string;
  notes?: string | null;
  activities?: string[] | null;
  street_id?: string | null;
  street?: {
    name: string;
    isBG?: boolean;
    city?: { name: string } | null;
    area?: { name: string } | null;
  } | null;
}

export interface HoursPdfMeta {
  title: string; // e.g. "Arbeitsstunden (Nur BG)"
  employeeName: string;
  periodLabel: string; // e.g. "KW 52 (21.12.2026 - 27.12.2026)"
  markBG?: boolean; // add "(BG)" behind BG streets
}

// ---------------------------------------------------------------------------
// Time helpers
// ---------------------------------------------------------------------------

function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function fromMinutes(total: number): string {
  const m = ((total % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// Duration between two times, handles midnight crossover (23:30 -> 00:15)
export function durationMinutes(start: string, end: string): number {
  let diff = toMinutes(end) - toMinutes(start);
  if (diff < 0) diff += 1440;
  return diff;
}

export function formatDuration(minutes: number): string {
  return `${Math.floor(minutes / 60)}h ${minutes % 60}min`;
}

// 150 -> "2,50"
export function formatDecimalHours(minutes: number): string {
  return (minutes / 60).toFixed(2).replace(".", ",");
}

function formatDateLabel(date: string): string {
  return new Date(date + "T00:00:00").toLocaleDateString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function formatWeekday(date: string): string {
  return new Date(date + "T00:00:00").toLocaleDateString("de-DE", { weekday: "long" });
}

function shortTime(time: string): string {
  return time.slice(0, 5);
}

// ---------------------------------------------------------------------------
// Data shaping (pure, tested)
// ---------------------------------------------------------------------------

export interface DaySummary {
  date: string;
  dateLabel: string;
  weekday: string;
  start: string; // earliest start
  end: string; // latest end
  minutes: number; // sum of all entries (same as in the app)
  entries: number;
  streets: number;
  areas: string[];
  activities: string[];
}

export interface AreaRow {
  city: string;
  area: string;
  streets: number;
  entries: number;
  days: number;
  minutes: number;
  start: string;
  end: string;
  activities: string[];
}

const NO_CITY = "Ohne Stadt";
const NO_AREA = "Ohne Gebiet";

function sortLogs(logs: HoursPdfLog[]): HoursPdfLog[] {
  return [...logs].sort((a, b) =>
    a.date !== b.date ? a.date.localeCompare(b.date) : a.start_time.localeCompare(b.start_time)
  );
}

function streetKey(log: HoursPdfLog): string {
  return log.street_id ?? `${log.street?.city?.name ?? ""}|${log.street?.name ?? ""}`;
}

function areaLabel(log: HoursPdfLog): { city: string; area: string } {
  return {
    city: log.street?.city?.name || NO_CITY,
    area: log.street?.area?.name || NO_AREA,
  };
}

// Earliest start and latest end of a set of entries (end may pass midnight)
function timeSpan(logs: HoursPdfLog[]): { start: string; end: string } {
  let first = Infinity;
  let last = -Infinity;
  for (const log of logs) {
    const s = toMinutes(log.start_time);
    first = Math.min(first, s);
    last = Math.max(last, s + durationMinutes(log.start_time, log.end_time));
  }
  if (!isFinite(first)) return { start: "-", end: "-" };
  return { start: fromMinutes(first), end: fromMinutes(last) };
}

function collectActivities(logs: HoursPdfLog[]): string[] {
  const set = new Set<string>();
  logs.forEach((l) => l.activities?.forEach((a) => set.add(a)));
  return [...set];
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

export function summarizeDays(logs: HoursPdfLog[]): DaySummary[] {
  const byDate = groupBy(sortLogs(logs), (l) => l.date);
  return [...byDate.entries()].map(([date, dayLogs]) => {
    const span = timeSpan(dayLogs);
    const areas = [...new Set(dayLogs.map((l) => {
      const { city, area } = areaLabel(l);
      return `${city} – ${area}`;
    }))];
    return {
      date,
      dateLabel: formatDateLabel(date),
      weekday: formatWeekday(date),
      start: span.start,
      end: span.end,
      minutes: dayLogs.reduce((sum, l) => sum + durationMinutes(l.start_time, l.end_time), 0),
      entries: dayLogs.length,
      streets: new Set(dayLogs.map(streetKey)).size,
      areas,
      activities: collectActivities(dayLogs),
    };
  });
}

function toAreaRow(areaLogs: HoursPdfLog[]): AreaRow {
  const { city, area } = areaLabel(areaLogs[0]);
  const span = timeSpan(areaLogs);
  return {
    city,
    area,
    streets: new Set(areaLogs.map(streetKey)).size,
    entries: areaLogs.length,
    days: new Set(areaLogs.map((l) => l.date)).size,
    minutes: areaLogs.reduce((sum, l) => sum + durationMinutes(l.start_time, l.end_time), 0),
    start: span.start,
    end: span.end,
    activities: collectActivities(areaLogs),
  };
}

function areaKey(log: HoursPdfLog): string {
  const { city, area } = areaLabel(log);
  return `${city}\u0000${area}`;
}

// Totals per Stadt + Gebiet for the whole period, sorted by name
export function groupByArea(logs: HoursPdfLog[]): AreaRow[] {
  const groups = groupBy(sortLogs(logs), areaKey);
  return [...groups.values()]
    .map(toAreaRow)
    .sort((a, b) => a.city.localeCompare(b.city, "de") || a.area.localeCompare(b.area, "de"));
}

// Pause after which work in the same Gebiet counts as a new round
export const ROUND_GAP_MINUTES = 30;

// Chronological blocks for one day: a new row starts when the Gebiet changes
// or when there is a pause of more than `gapMinutes`. So
// Gebiet A 08-10, Gebiet B 10-11, Gebiet A 12-15 gives three rows, not "A 08-15".
export function groupAreaRuns(dayLogs: HoursPdfLog[], gapMinutes = ROUND_GAP_MINUTES): AreaRow[] {
  const runs: HoursPdfLog[][] = [];
  let current: HoursPdfLog[] = [];
  let currentKey = "";
  let currentEnd = -Infinity;

  for (const log of sortLogs(dayLogs)) {
    const key = areaKey(log);
    const start = toMinutes(log.start_time);
    const end = start + durationMinutes(log.start_time, log.end_time);
    if (current.length > 0 && (key !== currentKey || start - currentEnd > gapMinutes)) {
      runs.push(current);
      current = [];
      currentEnd = -Infinity;
    }
    current.push(log);
    currentKey = key;
    currentEnd = Math.max(currentEnd, end);
  }
  if (current.length > 0) runs.push(current);
  return runs.map(toAreaRow);
}

// Safe file name: "Arbeitsstunden_Max_Mustermann_KW52_2026.pdf"
export function hoursPdfFilename(employeeName: string, periodKey: string): string {
  const clean = (s: string) =>
    s
      .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
      .replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue")
      .replace(/ß/g, "ss")
      .replace(/[^A-Za-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "");
  return `Arbeitsstunden_${clean(employeeName) || "Mitarbeiter"}_${clean(periodKey)}.pdf`;
}

// ---------------------------------------------------------------------------
// PDF rendering
// ---------------------------------------------------------------------------

type RGB = [number, number, number];
const PRIMARY: RGB = [100, 108, 255];
const TEXT: RGB = [40, 40, 40];
const GRAY: RGB = [130, 130, 130];
const GREEN: RGB = [46, 125, 50];
const MARGIN = 14;
const FOOTER_SPACE = 18;

const SECTION_TITLES: Record<HoursPdfLevel, string> = {
  days: "Übersicht nach Tagen",
  areas: "Übersicht nach Tagen und Gebieten",
  detail: "Detaillierte Übersicht",
  areaSummary: "Summe pro Gebiet",
};

const tableBase = {
  theme: "striped" as const,
  margin: { left: MARGIN, right: MARGIN, top: 16, bottom: FOOTER_SPACE },
  styles: { fontSize: 9, cellPadding: 2.2, textColor: TEXT, overflow: "linebreak" as const },
  headStyles: { fillColor: PRIMARY, textColor: 255, fontStyle: "bold" as const, fontSize: 8 },
  alternateRowStyles: { fillColor: [247, 248, 255] as RGB },
  footStyles: { fillColor: [232, 245, 233] as RGB, textColor: GREEN, fontStyle: "bold" as const, fontSize: 9 },
};

const durationStyle = { textColor: GREEN, fontStyle: "bold" as const };

function pageSize(doc: jsPDF) {
  return { w: doc.internal.pageSize.getWidth(), h: doc.internal.pageSize.getHeight() };
}

// Start a new page when less than `needed` mm are left
function ensureSpace(doc: jsPDF, y: number, needed: number): number {
  if (y + needed > pageSize(doc).h - FOOTER_SPACE) {
    doc.addPage();
    return 18;
  }
  return y;
}

function drawHeader(doc: jsPDF, meta: HoursPdfMeta, totalMinutes: number, days: number, entries: number): number {
  const { w } = pageSize(doc);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  doc.setTextColor(...PRIMARY);
  doc.text(meta.title, MARGIN, 20);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(...GRAY);
  doc.text(`${COMPANY_CONFIG.name} - ${COMPANY_CONFIG.serviceName}`, MARGIN, 27);

  // Total box (right)
  const boxW = 50;
  const boxX = w - MARGIN - boxW;
  doc.setFillColor(...PRIMARY);
  doc.roundedRect(boxX, 10, boxW, 23, 3, 3, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(7.5);
  doc.text("GESAMTZEIT", boxX + boxW / 2, 16, { align: "center" });
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(formatDuration(totalMinutes), boxX + boxW / 2, 24, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.text(`${formatDecimalHours(totalMinutes)} Std.`, boxX + boxW / 2, 30, { align: "center" });

  // Info row
  const infos: [string, string, number][] = [
    ["MITARBEITER", meta.employeeName, 58],
    ["ZEITRAUM", meta.periodLabel, 78],
    ["ARBEITSTAGE", String(days), 26],
    ["EINTRÄGE", String(entries), 20],
  ];
  let x = MARGIN;
  for (const [label, value, width] of infos) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...GRAY);
    doc.text(label, x, 41);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(...TEXT);
    const fitted = doc.splitTextToSize(value, width - 3)[0] ?? "";
    doc.text(fitted, x, 47);
    x += width;
  }

  doc.setDrawColor(...PRIMARY);
  doc.setLineWidth(0.8);
  doc.line(MARGIN, 52, w - MARGIN, 52);
  return 60;
}

function drawSectionTitle(doc: jsPDF, title: string, y: number): number {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.setTextColor(...TEXT);
  doc.text(title, MARGIN, y);
  return y + 5;
}

function drawDayBar(doc: jsPDF, label: string, stats: string, y: number): number {
  const { w } = pageSize(doc);
  doc.setFillColor(240, 241, 255);
  doc.rect(MARGIN, y, w - 2 * MARGIN, 8, "F");
  doc.setFillColor(...PRIMARY);
  doc.rect(MARGIN, y, 1.2, 8, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...TEXT);
  doc.text(label, MARGIN + 4, y + 5.5);
  doc.setFontSize(9);
  doc.setTextColor(...PRIMARY);
  doc.text(stats, w - MARGIN - 3, y + 5.5, { align: "right" });
  return y + 9;
}

function entriesLabel(n: number): string {
  return `${n} ${n === 1 ? "Eintrag" : "Einträge"}`;
}

function renderDays(doc: jsPDF, logs: HoursPdfLog[], opts: HoursPdfOptions, y: number): number {
  const days = summarizeDays(logs);
  const total = days.reduce((s, d) => s + d.minutes, 0);
  const head = ["Datum", "Wochentag", "Beginn", "Ende", "Arbeitszeit", "Std. (dez.)"];
  if (opts.showActivities) head.push("Tätigkeit");

  const body: RowInput[] = days.map((d) => {
    const row: RowInput = [d.dateLabel, d.weekday, d.start, d.end, formatDuration(d.minutes), formatDecimalHours(d.minutes)];
    if (opts.showActivities) row.push(formatActivities(d.activities) || "-");
    return row;
  });
  const foot: RowInput = [`Gesamt (${days.length} ${days.length === 1 ? "Tag" : "Tage"})`, "", "", "", formatDuration(total), formatDecimalHours(total)];
  if (opts.showActivities) foot.push("");

  autoTable(doc, {
    ...tableBase,
    startY: y,
    head: [head],
    body,
    foot: [foot],
    showFoot: "lastPage",
    columnStyles: { 4: durationStyle },
  });
  return doc.lastAutoTable.finalY + 8;
}

function renderDayAreas(doc: jsPDF, logs: HoursPdfLog[], opts: HoursPdfOptions, y: number): number {
  const days = summarizeDays(logs);
  const byDate = groupBy(logs, (l) => l.date);
  for (const day of days) {
    y = ensureSpace(doc, y, 30);
    y = drawDayBar(doc, `${day.weekday}, ${day.dateLabel}`, `${day.start} - ${day.end} Uhr • ${formatDuration(day.minutes)}`, y);
    const head = ["Stadt", "Gebiet", "Straßen", "Von", "Bis", "Arbeitszeit"];
    if (opts.showActivities) head.push("Tätigkeit");
    const body: RowInput[] = groupAreaRuns(byDate.get(day.date) ?? []).map((r) => {
      const row: RowInput = [r.city, r.area, String(r.streets), r.start, r.end, formatDuration(r.minutes)];
      if (opts.showActivities) row.push(formatActivities(r.activities) || "-");
      return row;
    });
    autoTable(doc, {
      ...tableBase,
      startY: y,
      head: [head],
      body,
      columnStyles: { 5: durationStyle },
    });
    y = doc.lastAutoTable.finalY + 6;
  }
  return y + 2;
}

function renderDetail(doc: jsPDF, logs: HoursPdfLog[], opts: HoursPdfOptions, meta: HoursPdfMeta, y: number): number {
  const days = summarizeDays(logs);
  const byDate = groupBy(sortLogs(logs), (l) => l.date);
  for (const day of days) {
    y = ensureSpace(doc, y, 30);
    y = drawDayBar(doc, `${day.weekday}, ${day.dateLabel}`, `${entriesLabel(day.entries)} • ${formatDuration(day.minutes)}`, y);
    const head = ["Stadt", "Straße", "Von", "Bis", "Dauer"];
    if (opts.showActivities) head.push("Tätigkeit");
    if (opts.showNotes) head.push("Notizen");
    const body: RowInput[] = (byDate.get(day.date) ?? []).map((log) => {
      const bg = meta.markBG && log.street?.isBG ? " (BG)" : "";
      const row: RowInput = [
        log.street?.city?.name || "-",
        (log.street?.name || "-") + bg,
        shortTime(log.start_time),
        shortTime(log.end_time),
        formatDuration(durationMinutes(log.start_time, log.end_time)),
      ];
      if (opts.showActivities) row.push(formatActivities(log.activities) || "-");
      if (opts.showNotes) row.push(log.notes || "-");
      return row;
    });
    autoTable(doc, {
      ...tableBase,
      startY: y,
      head: [head],
      body,
      columnStyles: { 2: { cellWidth: 14 }, 3: { cellWidth: 14 }, 4: { ...durationStyle, cellWidth: 22 } },
    });
    y = doc.lastAutoTable.finalY + 6;
  }
  return y + 2;
}

function renderAreaSummary(doc: jsPDF, logs: HoursPdfLog[], opts: HoursPdfOptions, y: number): number {
  const rows = groupByArea(logs);
  const total = rows.reduce((s, r) => s + r.minutes, 0);
  const head = ["Stadt", "Gebiet", "Tage", "Straßen", "Arbeitszeit", "Std. (dez.)"];
  if (opts.showActivities) head.push("Tätigkeit");
  const body: RowInput[] = rows.map((r) => {
    const row: RowInput = [r.city, r.area, String(r.days), String(r.streets), formatDuration(r.minutes), formatDecimalHours(r.minutes)];
    if (opts.showActivities) row.push(formatActivities(r.activities) || "-");
    return row;
  });
  const foot: RowInput = ["Gesamt", "", "", "", formatDuration(total), formatDecimalHours(total)];
  if (opts.showActivities) foot.push("");

  autoTable(doc, {
    ...tableBase,
    startY: y,
    head: [head],
    body,
    foot: [foot],
    showFoot: "lastPage",
    columnStyles: { 4: durationStyle },
  });
  return doc.lastAutoTable.finalY + 8;
}

function drawSignature(doc: jsPDF, y: number): void {
  const { w } = pageSize(doc);
  y = ensureSpace(doc, y, 32);
  const lineW = 75;
  const lineY = y + 20;
  doc.setDrawColor(...GRAY);
  doc.setLineWidth(0.3);
  doc.line(MARGIN, lineY, MARGIN + lineW, lineY);
  doc.line(w - MARGIN - lineW, lineY, w - MARGIN, lineY);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...GRAY);
  doc.text("Datum, Unterschrift Mitarbeiter", MARGIN, lineY + 5);
  doc.text("Datum, Unterschrift Arbeitgeber", w - MARGIN - lineW, lineY + 5);
}

function drawFooters(doc: jsPDF): void {
  const { w, h } = pageSize(doc);
  const now = new Date();
  const created = `Erstellt: ${now.toLocaleDateString("de-DE")} um ${now.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })} Uhr`;
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setDrawColor(225, 225, 225);
    doc.setLineWidth(0.3);
    doc.line(MARGIN, h - 13, w - MARGIN, h - 13);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...GRAY);
    doc.text(COMPANY_CONFIG.footerText, MARGIN, h - 8);
    doc.text(`${created} • Seite ${i}/${pages}`, w - MARGIN, h - 8, { align: "right" });
  }
}

export function buildHoursPdf(logs: HoursPdfLog[], meta: HoursPdfMeta, options: HoursPdfOptions): jsPDF {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const totalMinutes = logs.reduce((s, l) => s + durationMinutes(l.start_time, l.end_time), 0);
  const days = new Set(logs.map((l) => l.date)).size;

  let y = drawHeader(doc, meta, totalMinutes, days, logs.length);
  y = drawSectionTitle(doc, SECTION_TITLES[options.level], y);

  switch (options.level) {
    case "days":
      y = renderDays(doc, logs, options, y);
      break;
    case "areas":
      y = renderDayAreas(doc, logs, options, y);
      break;
    case "areaSummary":
      y = renderAreaSummary(doc, logs, options, y);
      break;
    default:
      y = renderDetail(doc, logs, options, meta, y);
  }

  if (options.showSignature) drawSignature(doc, y);
  drawFooters(doc);
  return doc;
}
