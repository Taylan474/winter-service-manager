import { useState } from "react";
import {
  DEFAULT_HOURS_PDF_OPTIONS,
  HOURS_PDF_LEVELS,
  type HoursPdfOptions,
} from "../lib/hours-pdf";
import type { PdfDeliveryMode } from "../lib/pdf-share";
import "../styles/pdf-export-modal.css";

const STORAGE_KEY = "workhours_pdf_options";

function loadPdfOptions(): HoursPdfOptions {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_HOURS_PDF_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<HoursPdfOptions>;
    const level = HOURS_PDF_LEVELS.some((l) => l.id === parsed.level)
      ? parsed.level!
      : DEFAULT_HOURS_PDF_OPTIONS.level;
    return {
      level,
      showActivities: parsed.showActivities ?? DEFAULT_HOURS_PDF_OPTIONS.showActivities,
      showNotes: parsed.showNotes ?? DEFAULT_HOURS_PDF_OPTIONS.showNotes,
      showSignature: parsed.showSignature ?? DEFAULT_HOURS_PDF_OPTIONS.showSignature,
    };
  } catch {
    return DEFAULT_HOURS_PDF_OPTIONS;
  }
}

function savePdfOptions(options: HoursPdfOptions) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    // ignore (private mode / storage full)
  }
}

interface PdfExportModalProps {
  employeeName: string;
  periodLabel: string;
  entryCount: number;
  daysWorked: number;
  canShare: boolean;
  onExport: (options: HoursPdfOptions, mode: PdfDeliveryMode) => void;
  onClose: () => void;
}

// Choose how detailed the work hours PDF should be
export default function PdfExportModal({
  employeeName,
  periodLabel,
  entryCount,
  daysWorked,
  canShare,
  onExport,
  onClose,
}: PdfExportModalProps) {
  const [options, setOptions] = useState<HoursPdfOptions>(loadPdfOptions);

  const update = (patch: Partial<HoursPdfOptions>) => setOptions((o) => ({ ...o, ...patch }));

  const submit = (mode: PdfDeliveryMode) => {
    savePdfOptions(options);
    onExport(options, mode);
  };

  return (
    <div className="pdf-export-overlay" onClick={onClose}>
      <div
        className="pdf-export-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pdf-export-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pdf-export-header">
          <div>
            <h3 id="pdf-export-title">PDF Export</h3>
            <p className="pdf-export-sub">
              {employeeName} • {periodLabel}
              <br />
              {daysWorked} {daysWorked === 1 ? "Tag" : "Tage"} • {entryCount} {entryCount === 1 ? "Eintrag" : "Einträge"}
            </p>
          </div>
          <button className="pdf-export-close" onClick={onClose} type="button" aria-label="Schließen">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="pdf-export-body">
          <div className="pdf-export-label">Was soll im PDF stehen?</div>
          <div className="pdf-level-list" role="radiogroup" aria-label="Detailstufe">
            {HOURS_PDF_LEVELS.map((level) => (
              <label
                key={level.id}
                className={`pdf-level-option ${options.level === level.id ? "selected" : ""}`}
              >
                <input
                  type="radio"
                  name="pdf-level"
                  value={level.id}
                  checked={options.level === level.id}
                  onChange={() => update({ level: level.id })}
                />
                <span className="pdf-level-text">
                  <span className="pdf-level-title">{level.label}</span>
                  <span className="pdf-level-desc">{level.description}</span>
                </span>
              </label>
            ))}
          </div>

          <div className="pdf-export-label">Zusätzlich</div>
          <div className="pdf-toggle-list">
            <label className="pdf-toggle">
              <input
                type="checkbox"
                checked={options.showActivities}
                onChange={(e) => update({ showActivities: e.target.checked })}
              />
              <span>Tätigkeiten (Schnee, Salz, Splitt)</span>
            </label>
            <label className={`pdf-toggle ${options.level !== "detail" ? "disabled" : ""}`}>
              <input
                type="checkbox"
                checked={options.level === "detail" && options.showNotes}
                disabled={options.level !== "detail"}
                onChange={(e) => update({ showNotes: e.target.checked })}
              />
              <span>
                Notizen
                {options.level !== "detail" && <small> (nur bei „Ausführlich“)</small>}
              </span>
            </label>
            <label className="pdf-toggle">
              <input
                type="checkbox"
                checked={options.showSignature}
                onChange={(e) => update({ showSignature: e.target.checked })}
              />
              <span>Unterschriftsfeld (Mitarbeiter / Arbeitgeber)</span>
            </label>
          </div>
        </div>

        <div className="pdf-export-footer">
          <button type="button" className="pdf-export-cancel" onClick={onClose}>
            Abbrechen
          </button>
          <button type="button" className="pdf-export-submit" onClick={() => submit("auto")}>
            {canShare ? "PDF teilen / speichern" : "PDF herunterladen"}
          </button>
        </div>
        {canShare && (
          <button type="button" className="pdf-export-download-link" onClick={() => submit("download")}>
            Stattdessen direkt herunterladen
          </button>
        )}
      </div>
    </div>
  );
}
