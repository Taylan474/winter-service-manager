import { useCallback, useEffect, useMemo, useState } from "react";
import { todayString } from "../../lib/date-utils";
import {
  computeTotals,
  deleteDocument,
  emptyLine,
  formatDocDate,
  formatDocNumber,
  formatEuro,
  listDocuments,
  loadProfile,
  newDocument,
  updateStatus,
  STATUS_BY_TYPE,
  STATUS_LABELS,
  type BusinessDocument,
  type CompanyProfile,
  type DocStatus,
  type DocType,
} from "../../lib/business-documents";
import ConfirmModal from "../ConfirmModal";
import DocumentEditor from "./DocumentEditor";
import CompanyProfileForm from "./CompanyProfileForm";
import "../../styles/documents.css";

interface Props {
  userId: string;
}

type Filter = "alle" | DocType;

// Rechnungen & Angebote: list, create, edit, print
export default function DocumentsManager({ userId }: Props) {
  const [docs, setDocs] = useState<BusinessDocument[]>([]);
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("alle");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<BusinessDocument | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<BusinessDocument | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [p, d] = await Promise.all([loadProfile(), listDocuments()]);
    const err = p.error || d.error;
    setError(
      err
        ? err.includes("does not exist") || err.includes("schema cache")
          ? "Die Datenbank-Tabellen fehlen noch. Bitte Migration 004_business_documents.sql in Supabase ausführen."
          : "Fehler beim Laden: " + err
        : null
    );
    setProfile(p.data);
    setDocs(d.data);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      if (filter !== "alle" && d.doc_type !== filter) return false;
      if (!q) return true;
      return [d.recipient_title, d.recipient_address, d.for_text, d.body, formatDocNumber(d), ...d.lines.map((l) => l.text)]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [docs, filter, search]);

  const openNew = (type: DocType) => setEditing(newDocument(type, profile, todayString()));

  const duplicate = (d: BusinessDocument) => {
    const copy: BusinessDocument = { ...d, id: undefined, number: null, doc_date: todayString(), status: "entwurf", source_offer_id: null };
    setEditing(copy);
  };

  // Offer accepted -> create an invoice with the same recipient and the offer text as rows
  const offerToInvoice = (offer: BusinessDocument) => {
    const base = newDocument("rechnung", profile, todayString());
    const bodyLines = offer.body.split("\n").filter((l) => l.trim() !== "").map((text) => ({ ...emptyLine(), text }));
    const footer = base.lines.filter((l) => l.text.trim() !== "");
    setEditing({
      ...base,
      recipient_title: offer.recipient_title,
      recipient_address: offer.recipient_address,
      for_text: offer.for_text,
      lines: [
        { ...emptyLine(), text: `Laut Angebot vom ${formatDocDate(offer.doc_date, "rechnung")}`, bold: true },
        ...bodyLines,
        emptyLine(),
        ...footer,
      ],
      source_offer_id: offer.id ?? null,
    });
    if (offer.id && offer.status !== "angenommen") {
      updateStatus(offer.id, "angenommen").then(() => load());
    }
  };

  const changeStatus = async (d: BusinessDocument, status: DocStatus) => {
    if (!d.id) return;
    const err = await updateStatus(d.id, status);
    if (err) {
      setError("Status nicht gespeichert: " + err);
      return;
    }
    setDocs((prev) => prev.map((x) => (x.id === d.id ? { ...x, status } : x)));
  };

  const doDelete = async () => {
    if (!confirmDelete?.id) return;
    const err = await deleteDocument(confirmDelete.id);
    setConfirmDelete(null);
    if (err) setError("Nicht gelöscht: " + err);
    else load();
  };

  if (showProfile && profile) {
    return (
      <CompanyProfileForm
        profile={profile}
        onClose={() => setShowProfile(false)}
        onSaved={(p) => {
          setProfile(p);
          setShowProfile(false);
        }}
      />
    );
  }

  if (editing) {
    return (
      <DocumentEditor
        key={editing.id ?? "new"}
        initial={editing}
        profile={profile}
        userId={userId}
        onClose={() => {
          setEditing(null);
          load();
        }}
        onSaved={(saved) => {
          setDocs((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
          // keep the profile's "next number" in sync for the settings form
          loadProfile().then((p) => p.data && setProfile(p.data));
        }}
      />
    );
  }

  return (
    <div className="docs-manager">
      <div className="docs-actions">
        <button className="doc-btn primary" onClick={() => openNew("rechnung")} disabled={!!error}>＋ Neue Rechnung</button>
        <button className="doc-btn primary alt" onClick={() => openNew("angebot")} disabled={!!error}>＋ Neues Angebot</button>
        <button className="doc-btn" onClick={() => setShowProfile(true)} disabled={!profile}>⚙️ Firmendaten</button>
      </div>

      {error && <div className="doc-message error">{error}</div>}
      {profile && !profile.owner_name && !error && (
        <div className="doc-message warn">
          Bitte zuerst die <strong>Firmendaten</strong> eintragen (Name, Adresse, Bank, Steuernummer). Sie erscheinen auf jeder Rechnung.
        </div>
      )}

      <div className="docs-filter">
        {(["alle", "rechnung", "angebot"] as Filter[]).map((f) => (
          <button key={f} className={filter === f ? "active" : ""} onClick={() => setFilter(f)}>
            {f === "alle" ? "Alle" : f === "rechnung" ? "Rechnungen" : "Angebote"}
          </button>
        ))}
        <input type="search" placeholder="Suchen (Name, Adresse, Nr. …)" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      {loading ? (
        <div className="docs-empty">Lade…</div>
      ) : filtered.length === 0 ? (
        <div className="docs-empty">Noch keine Dokumente.</div>
      ) : (
        <div className="docs-list">
          {filtered.map((d) => (
            <div key={d.id} className={`docs-item ${d.doc_type}`}>
              <button className="docs-item-main" onClick={() => setEditing(d)}>
                <span className={`docs-type ${d.doc_type}`}>{d.doc_type === "rechnung" ? "Rechnung" : "Angebot"}</span>
                <span className="docs-nr">{formatDocNumber(d)}</span>
                <span className="docs-who">{d.recipient_title || d.for_text.split("\n")[0] || "—"}</span>
                <span className="docs-date">{formatDocDate(d.doc_date, "rechnung")}</span>
                <span className="docs-sum">{d.doc_type === "rechnung" ? formatEuro(computeTotals(d).total) : d.total_text.split("\n").filter(Boolean).slice(-1)[0] ?? ""}</span>
              </button>
              <div className="docs-item-tools">
                <select value={d.status} onChange={(e) => changeStatus(d, e.target.value as DocStatus)} className={`docs-status ${d.status}`}>
                  {STATUS_BY_TYPE[d.doc_type].map((s) => (
                    <option key={s} value={s}>{STATUS_LABELS[s]}</option>
                  ))}
                </select>
                <button className="doc-btn small" onClick={() => duplicate(d)} title="Als Vorlage für ein neues Dokument">Kopieren</button>
                {d.doc_type === "angebot" && (
                  <button className="doc-btn small" onClick={() => offerToInvoice(d)}>→ Rechnung</button>
                )}
                <button className="doc-btn small danger" onClick={() => setConfirmDelete(d)}>Löschen</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {confirmDelete && (
        <ConfirmModal
          title="Dokument löschen?"
          message={`${confirmDelete.doc_type === "rechnung" ? "Rechnung" : "Angebot"} ${formatDocNumber(confirmDelete)} wird endgültig gelöscht. Tipp: Verschickte Rechnungen besser auf „Storniert“ setzen statt löschen.`}
          confirmText="Löschen"
          danger
          onConfirm={doDelete}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </div>
  );
}
