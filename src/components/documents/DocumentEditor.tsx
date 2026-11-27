import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "../../lib/supabase";
import {
  computeTotals,
  emptyLine,
  formatDocNumber,
  formatEuro,
  parseEuroInput,
  saveDocument,
  STATUS_BY_TYPE,
  STATUS_LABELS,
  type BusinessDocument,
  type CompanyProfile,
  type DocLine,
  type DocStatus,
} from "../../lib/business-documents";
import DocumentPreview from "./DocumentPreview";

interface Props {
  initial: BusinessDocument;
  profile: CompanyProfile | null;
  userId: string;
  onClose: () => void;
  onSaved: (doc: BusinessDocument) => void;
}

interface Customer {
  id: string;
  name: string;
  company: string | null;
  address: string | null;
  postal_code: string | null;
  city: string | null;
}

const A4_WIDTH_PX = 793.7; // 210mm at 96dpi

export default function DocumentEditor({ initial, profile, userId, onClose, onSaved }: Props) {
  const [doc, setDoc] = useState<BusinessDocument>(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "ok" | "error"; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [mobileView, setMobileView] = useState<"form" | "preview">("form");
  // Raw text of amount inputs, so typing "12," is not reformatted while typing
  const [amountDrafts, setAmountDrafts] = useState<Record<number, string>>({});
  const [otherDraft, setOtherDraft] = useState(initial.other_amount != null ? String(initial.other_amount).replace(".", ",") : "");

  const previewBoxRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.6);

  const isInvoice = doc.doc_type === "rechnung";
  const totals = useMemo(() => computeTotals(doc), [doc]);

  useEffect(() => {
    supabase
      .from("customers")
      .select("id, name, company, address, postal_code, city")
      .eq("is_active", true)
      .order("name")
      .then(({ data }) => setCustomers((data ?? []) as Customer[]));
  }, []);

  // Scale the A4 preview to the available width
  useEffect(() => {
    const el = previewBoxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(Math.min(1, (el.clientWidth - 16) / A4_WIDTH_PX)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [mobileView]);

  // Warn before closing the tab with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const update = <K extends keyof BusinessDocument>(key: K, value: BusinessDocument[K]) => {
    setDoc((d) => ({ ...d, [key]: value }));
    setDirty(true);
  };

  const updateLine = (i: number, patch: Partial<DocLine>) => {
    setDoc((d) => ({ ...d, lines: d.lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)) }));
    setDirty(true);
  };

  const addLine = (at?: number) => {
    setDoc((d) => {
      const next = [...d.lines];
      next.splice(at ?? next.length, 0, emptyLine());
      return { ...d, lines: next };
    });
    setAmountDrafts({});
    setDirty(true);
  };

  const removeLine = (i: number) => {
    setDoc((d) => ({ ...d, lines: d.lines.filter((_, idx) => idx !== i) }));
    setAmountDrafts({});
    setDirty(true);
  };

  const moveLine = (i: number, dir: -1 | 1) => {
    setDoc((d) => {
      const j = i + dir;
      if (j < 0 || j >= d.lines.length) return d;
      const next = [...d.lines];
      [next[i], next[j]] = [next[j], next[i]];
      return { ...d, lines: next };
    });
    setAmountDrafts({});
    setDirty(true);
  };

  const applyCustomer = (id: string) => {
    const c = customers.find((x) => x.id === id);
    if (!c) return;
    const cityLine = [c.postal_code, c.city].filter(Boolean).join(" ");
    setDoc((d) => ({
      ...d,
      recipient_title: c.company || c.name,
      recipient_address: [c.company ? c.name : "", c.address ?? "", cityLine ? `D - ${cityLine}` : ""].filter(Boolean).join("\n"),
    }));
    setDirty(true);
  };

  const save = async (): Promise<BusinessDocument | null> => {
    setSaving(true);
    setMessage(null);
    const { data, error } = await saveDocument(doc, userId);
    setSaving(false);
    if (error || !data) {
      setMessage({ type: "error", text: "Nicht gespeichert: " + (error ?? "Unbekannter Fehler") });
      return null;
    }
    setDoc(data);
    setDirty(false);
    setMessage({ type: "ok", text: `Gespeichert als ${formatDocNumber(data)}` });
    onSaved(data);
    return data;
  };

  const saveAndPrint = async () => {
    const saved = dirty || !doc.id ? await save() : doc;
    if (!saved) return;
    // The page title becomes the suggested file name in "Als PDF speichern"
    const oldTitle = document.title;
    document.title = `${saved.doc_type === "rechnung" ? "Rechnung" : "Angebot"} ${formatDocNumber(saved)}${saved.recipient_title ? " - " + saved.recipient_title : ""}`;
    const restore = () => {
      document.title = oldTitle;
      window.removeEventListener("afterprint", restore);
    };
    window.addEventListener("afterprint", restore);
    // let React render the saved version (with number) into the print root first
    setTimeout(() => window.print(), 150);
  };

  const close = () => {
    if (dirty && !window.confirm("Es gibt ungespeicherte Änderungen. Trotzdem schließen?")) return;
    onClose();
  };

  return (
    <div className="doc-editor">
      <div className="doc-editor-bar">
        <button className="doc-btn" onClick={close}>‹ Zurück zur Liste</button>
        <div className="doc-editor-title">
          {isInvoice ? "Rechnung" : "Angebot"} <span>{formatDocNumber(doc)}</span>
          {dirty && <em> · nicht gespeichert</em>}
        </div>
        <div className="doc-editor-actions">
          <button className="doc-btn" onClick={save} disabled={saving}>
            {saving ? "Speichern…" : "💾 Speichern"}
          </button>
          <button className="doc-btn primary" onClick={saveAndPrint} disabled={saving}>
            🖨️ Drucken / PDF
          </button>
        </div>
      </div>

      {message && <div className={`doc-message ${message.type}`}>{message.text}</div>}
      {!profile?.owner_name && (
        <div className="doc-message warn">
          Firmendaten fehlen noch (Name, Adresse, Bank …). Bitte zuerst unter „⚙️ Firmendaten“ eintragen.
        </div>
      )}

      <div className="doc-mobile-switch">
        <button className={mobileView === "form" ? "active" : ""} onClick={() => setMobileView("form")}>Bearbeiten</button>
        <button className={mobileView === "preview" ? "active" : ""} onClick={() => setMobileView("preview")}>Vorschau</button>
      </div>

      <div className={`doc-editor-body show-${mobileView}`}>
        <div className="doc-form">
          <section>
            <h3>Allgemein</h3>
            <div className="doc-row">
              <label>
                Datum
                <input type="date" value={doc.doc_date} onChange={(e) => e.target.value && update("doc_date", e.target.value)} />
              </label>
              <label>
                Status
                <select value={doc.status} onChange={(e) => update("status", e.target.value as DocStatus)}>
                  {STATUS_BY_TYPE[doc.doc_type].map((s) => (
                    <option key={s} value={s}>{STATUS_LABELS[s]}</option>
                  ))}
                </select>
              </label>
            </div>
          </section>

          <section>
            <h3>Empfänger</h3>
            {customers.length > 0 && (
              <label>
                Aus Kundenliste übernehmen
                <select value="" onChange={(e) => applyCustomer(e.target.value)}>
                  <option value="">– Kunde wählen –</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>{c.company ? `${c.company} (${c.name})` : c.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label>
              {isInvoice ? "Erste Zeile (fett/kursiv), z.B. „C/O Firma GmbH“" : "Name, z.B. „Berufsbetreuerin Frau …“"}
              <input value={doc.recipient_title} onChange={(e) => update("recipient_title", e.target.value)} />
            </label>
            <label>
              Adresse (eine Zeile pro Zeile)
              <textarea rows={3} value={doc.recipient_address} onChange={(e) => update("recipient_address", e.target.value)} placeholder={"Musterstraße 1\n\nD - 95030 Hof"} />
            </label>
            <label>
              {isInvoice ? "„FÜR:“ (Name / Ort, für wen gearbeitet wurde)" : "Objekt-Adresse oben rechts (optional)"}
              <textarea rows={2} value={doc.for_text} onChange={(e) => update("for_text", e.target.value)} />
            </label>
          </section>

          {isInvoice ? (
            <section>
              <h3>Positionen</h3>
              <p className="doc-hint">
                Jede Zeile = eine Zeile in der Rechnung. „Info“ ist die mittlere Spalte (z.B. „a 40€/h“). Betrag leer lassen für reine Textzeilen.
                {" "}<code>{"{nr}"}</code> und <code>{"{jahr}"}</code> werden automatisch ersetzt.
              </p>
              <div className="doc-lines">
                {doc.lines.map((l, i) => (
                  <div key={i} className="doc-line">
                    <div className="doc-line-main">
                      <input
                        className={`doc-line-text ${l.bold ? "bold" : ""}`}
                        value={l.text}
                        placeholder="Text"
                        onChange={(e) => updateLine(i, { text: e.target.value })}
                      />
                      <input
                        className="doc-line-info"
                        value={l.info}
                        placeholder="Info"
                        onChange={(e) => updateLine(i, { info: e.target.value })}
                      />
                      <input
                        className="doc-line-amount"
                        inputMode="decimal"
                        placeholder="Betrag €"
                        value={amountDrafts[i] ?? (l.amount != null ? String(l.amount).replace(".", ",") : "")}
                        onChange={(e) => {
                          setAmountDrafts((d) => ({ ...d, [i]: e.target.value }));
                          updateLine(i, { amount: parseEuroInput(e.target.value) });
                        }}
                        onBlur={() => setAmountDrafts((d) => {
                          const n = { ...d };
                          delete n[i];
                          return n;
                        })}
                      />
                    </div>
                    <div className="doc-line-tools">
                      <button title="Fett" className={l.bold ? "on" : ""} onClick={() => updateLine(i, { bold: !l.bold })}>B</button>
                      <button title="Nach oben" onClick={() => moveLine(i, -1)} disabled={i === 0}>↑</button>
                      <button title="Nach unten" onClick={() => moveLine(i, 1)} disabled={i === doc.lines.length - 1}>↓</button>
                      <button title="Zeile darunter einfügen" onClick={() => addLine(i + 1)}>＋</button>
                      <button title="Zeile löschen" className="danger" onClick={() => removeLine(i)}>✕</button>
                    </div>
                  </div>
                ))}
              </div>
              <button className="doc-btn" onClick={() => addLine()}>+ Zeile hinzufügen</button>

              <div className="doc-row doc-totals-input">
                <label>
                  Steuersatz %
                  <input
                    type="number"
                    step="0.01"
                    value={doc.tax_rate}
                    onChange={(e) => update("tax_rate", Number(e.target.value) || 0)}
                  />
                </label>
                <label>
                  Sonstiges €
                  <input
                    inputMode="decimal"
                    value={otherDraft}
                    onChange={(e) => {
                      setOtherDraft(e.target.value);
                      update("other_amount", parseEuroInput(e.target.value));
                    }}
                  />
                </label>
              </div>
              <div className="doc-sum">
                <div><span>Zwischensumme</span><strong>{formatEuro(totals.subtotal)}</strong></div>
                <div><span>Steuer ({doc.tax_rate}%)</span><strong>{formatEuro(totals.tax)}</strong></div>
                {totals.other ? <div><span>Sonstiges</span><strong>{formatEuro(totals.other)}</strong></div> : null}
                <div className="total"><span>Endsumme</span><strong>{formatEuro(totals.total)}</strong></div>
              </div>
            </section>
          ) : (
            <section>
              <h3>Angebotstext</h3>
              <label>
                Einleitung (fett/kursiv)
                <input value={doc.intro} onChange={(e) => update("intro", e.target.value)} />
              </label>
              <label>
                Text (Ort, Leistungen …)
                <textarea rows={6} value={doc.body} onChange={(e) => update("body", e.target.value)} placeholder={"Musterstraße 5, 95028 Hof, 1.OG Links\nWohnzimmer, Schlafzimmer und Kücheninhalt ausräumen"} />
              </label>
              <label>
                Kosten
                <textarea rows={3} value={doc.total_text} onChange={(e) => update("total_text", e.target.value)} placeholder={"Gesamtkosten:\n1600€ Netto inkl. Müllkosten"} />
              </label>
            </section>
          )}
        </div>

        <div className="doc-preview-box" ref={previewBoxRef}>
          <div className="doc-preview-scaler" style={{ width: A4_WIDTH_PX * scale, height: 1122.5 * scale }}>
            <div style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}>
              <DocumentPreview doc={doc} profile={profile} />
            </div>
          </div>
        </div>
      </div>

      {createPortal(
        <div id="print-root">
          <DocumentPreview doc={doc} profile={profile} />
        </div>,
        document.body
      )}
    </div>
  );
}
