import { useState } from "react";
import { saveProfile, type CompanyProfile } from "../../lib/business-documents";

interface Props {
  profile: CompanyProfile;
  onClose: () => void;
  onSaved: (p: CompanyProfile) => void;
}

type Field = { key: keyof CompanyProfile; label: string; placeholder?: string; multiline?: boolean; type?: "number" };

const GROUPS: { title: string; hint?: string; fields: Field[] }[] = [
  {
    title: "Kopf / Logo",
    fields: [
      { key: "logo_text_invoice", label: "Logo-Text Rechnung", placeholder: "S.T.H" },
      { key: "logo_text_offer", label: "Logo-Text Angebot", placeholder: "S.T.H Selbitz" },
      { key: "tagline", label: "Zeile unter dem Logo (Rechnung)", placeholder: "WOHNUNGSAUFLÖSUNGEN + UMZUG" },
      { key: "short_name", label: "Firmenkürzel (Angebot, fett)", placeholder: "S.T.H" },
    ],
  },
  {
    title: "Inhaber & Kontakt",
    fields: [
      { key: "owner_name", label: "Name Inhaber" },
      { key: "street", label: "Straße + Nr." },
      { key: "postal_city", label: "PLZ + Ort" },
      { key: "phone", label: "Telefon (Absender)" },
      { key: "phone_office", label: "Telefon Festnetz (Fußzeile, optional)" },
      { key: "email", label: "E-Mail" },
      { key: "website", label: "Website", placeholder: "www.beispiel.de" },
    ],
  },
  {
    title: "Bank & Steuer",
    hint: "Wird unten auf jeder Rechnung gedruckt.",
    fields: [
      { key: "bank_name", label: "Bank" },
      { key: "iban", label: "IBAN" },
      { key: "bic", label: "BIC" },
      { key: "tax_office", label: "Finanzamt (Ort)" },
      { key: "tax_number", label: "Steuer-/Ust-Nr." },
      { key: "default_tax_rate", label: "Standard-Steuersatz %", type: "number" },
    ],
  },
  {
    title: "Texte & Nummern",
    hint: "„Fußzeilen“ werden in jede NEUE Rechnung eingefügt. {nr} = Rechnungsnummer, {jahr} = Jahr.",
    fields: [
      { key: "thank_you_text", label: "Dankestext" },
      { key: "default_invoice_footer", label: "Fußzeilen neue Rechnung (eine pro Zeile)", multiline: true },
      { key: "default_offer_intro", label: "Standard-Einleitung Angebot" },
      { key: "next_invoice_number", label: "Nächste Rechnungsnummer", type: "number" },
      { key: "next_offer_number", label: "Nächste Angebotsnummer", type: "number" },
    ],
  },
];

// Admin form for the company data printed on every invoice/offer.
// The data is stored in the database (company_profile), never in the code.
export default function CompanyProfileForm({ profile, onClose, onSaved }: Props) {
  const [form, setForm] = useState<CompanyProfile>(profile);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (key: keyof CompanyProfile, value: string) => {
    const field = GROUPS.flatMap((g) => g.fields).find((f) => f.key === key);
    setForm((f) => ({ ...f, [key]: field?.type === "number" ? Number(value) : value }));
  };

  const submit = async () => {
    setSaving(true);
    setError(null);
    const err = await saveProfile(form);
    setSaving(false);
    if (err) {
      setError(err);
      return;
    }
    onSaved(form);
  };

  return (
    <div className="doc-profile">
      <div className="doc-editor-bar">
        <button className="doc-btn" onClick={onClose}>‹ Zurück</button>
        <div className="doc-editor-title">Firmendaten</div>
        <div className="doc-editor-actions">
          <button className="doc-btn primary" onClick={submit} disabled={saving}>
            {saving ? "Speichern…" : "💾 Speichern"}
          </button>
        </div>
      </div>
      {error && <div className="doc-message error">Nicht gespeichert: {error}</div>}

      <div className="doc-form doc-profile-form">
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h3>{g.title}</h3>
            {g.hint && <p className="doc-hint">{g.hint}</p>}
            <div className="doc-grid">
              {g.fields.map((f) => (
                <label key={f.key} className={f.multiline ? "wide" : ""}>
                  {f.label}
                  {f.multiline ? (
                    <textarea rows={4} value={String(form[f.key] ?? "")} onChange={(e) => set(f.key, e.target.value)} />
                  ) : (
                    <input
                      type={f.type === "number" ? "number" : "text"}
                      value={String(form[f.key] ?? "")}
                      placeholder={f.placeholder}
                      onChange={(e) => set(f.key, e.target.value)}
                    />
                  )}
                </label>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
