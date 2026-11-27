// Rechnungen & Angebote in the company's own design (see supabase/migrations/004_business_documents.sql)
import { supabase } from "./supabase";

export type DocType = "rechnung" | "angebot";
export type DocStatus = "entwurf" | "gesendet" | "bezahlt" | "angenommen" | "abgelehnt" | "storniert";

export interface DocLine {
  text: string;
  info: string; // e.g. "a 40€/h"
  amount: number | null;
  bold: boolean;
}

export interface BusinessDocument {
  id?: string;
  doc_type: DocType;
  number: number | null; // null until first save
  doc_date: string; // YYYY-MM-DD
  recipient_title: string;
  recipient_address: string;
  for_text: string;
  lines: DocLine[];
  tax_rate: number;
  other_amount: number | null;
  intro: string;
  body: string;
  total_text: string;
  status: DocStatus;
  source_offer_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface CompanyProfile {
  logo_text_invoice: string;
  logo_text_offer: string;
  tagline: string;
  owner_name: string;
  short_name: string;
  street: string;
  postal_city: string;
  phone: string;
  phone_office: string;
  email: string;
  website: string;
  bank_name: string;
  iban: string;
  bic: string;
  tax_office: string;
  tax_number: string;
  thank_you_text: string;
  default_tax_rate: number;
  default_invoice_footer: string;
  default_offer_intro: string;
  next_invoice_number: number;
  next_offer_number: number;
}

export const STATUS_LABELS: Record<DocStatus, string> = {
  entwurf: "Entwurf",
  gesendet: "Verschickt",
  bezahlt: "Bezahlt",
  angenommen: "Angenommen",
  abgelehnt: "Abgelehnt",
  storniert: "Storniert",
};

export const STATUS_BY_TYPE: Record<DocType, DocStatus[]> = {
  rechnung: ["entwurf", "gesendet", "bezahlt", "storniert"],
  angebot: ["entwurf", "gesendet", "angenommen", "abgelehnt"],
};

export const emptyLine = (): DocLine => ({ text: "", info: "", amount: null, bold: false });

const euro = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
export function formatEuro(v: number | null | undefined): string {
  return v == null || Number.isNaN(v) ? "" : euro.format(v);
}

// "000-000114" like the original invoices
export function formatInvoiceNumber(n: number | null): string {
  if (n == null) return "(wird beim Speichern vergeben)";
  return `000-${String(n).padStart(6, "0")}`;
}

export function formatOfferNumber(n: number | null): string {
  if (n == null) return "(neu)";
  return `ANG-${String(n).padStart(4, "0")}`;
}

export function formatDocNumber(doc: Pick<BusinessDocument, "doc_type" | "number">): string {
  return doc.doc_type === "rechnung" ? formatInvoiceNumber(doc.number) : formatOfferNumber(doc.number);
}

// Invoice: 27.10.2026  |  Offer: 17. Nov. 26 (as in the originals)
export function formatDocDate(date: string, type: DocType): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  if (type === "rechnung") return dt.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
  const month = dt.toLocaleDateString("de-DE", { month: "short" }).replace(".", "");
  return `${d}. ${month}. ${String(y).slice(2)}`;
}

export function computeTotals(doc: Pick<BusinessDocument, "lines" | "tax_rate" | "other_amount">) {
  const subtotal = round2(doc.lines.reduce((s, l) => s + (l.amount ?? 0), 0));
  const tax = round2((subtotal * (doc.tax_rate ?? 0)) / 100);
  const other = doc.other_amount ?? 0;
  const total = round2(subtotal + tax + other);
  return { subtotal, tax, other, total };
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

// Parse "1.234,56" / "1234.56" / "200 €" -> number
export function parseEuroInput(v: string): number | null {
  const cleaned = v.replace(/[€\s]/g, "");
  if (!cleaned) return null;
  const normalized = cleaned.includes(",") ? cleaned.replace(/\./g, "").replace(",", ".") : cleaned;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

export function fillPlaceholders(text: string, nr: number | null, date: string): string {
  return text
    .replace(/\{nr\}/g, nr != null ? String(nr).padStart(4, "0") : "____")
    .replace(/\{jahr\}/g, date.slice(0, 4));
}

export function newDocument(type: DocType, profile: CompanyProfile | null, today: string): BusinessDocument {
  const footer = (profile?.default_invoice_footer ?? "")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((text) => ({ ...emptyLine(), text }));
  return {
    doc_type: type,
    number: null,
    doc_date: today,
    recipient_title: "",
    recipient_address: "",
    for_text: "",
    lines: type === "rechnung" ? [{ ...emptyLine(), bold: true }, emptyLine(), emptyLine(), ...footer] : [],
    tax_rate: profile?.default_tax_rate ?? 19,
    other_amount: null,
    intro: type === "angebot" ? profile?.default_offer_intro ?? "" : "",
    body: "",
    total_text: type === "angebot" ? "Gesamtkosten:\n" : "",
    status: "entwurf",
  };
}

// ---------- DB access ----------

export async function loadProfile(): Promise<{ data: CompanyProfile | null; error: string | null }> {
  const { data, error } = await supabase.from("company_profile").select("*").eq("id", 1).maybeSingle();
  if (error) return { data: null, error: error.message };
  return { data: data as CompanyProfile | null, error: null };
}

export async function saveProfile(profile: CompanyProfile): Promise<string | null> {
  const { error } = await supabase
    .from("company_profile")
    .upsert({ id: 1, ...profile, updated_at: new Date().toISOString() });
  return error ? error.message : null;
}

export async function listDocuments(): Promise<{ data: BusinessDocument[]; error: string | null }> {
  const { data, error } = await supabase
    .from("business_documents")
    .select("*")
    .order("doc_date", { ascending: false })
    .order("number", { ascending: false });
  return { data: (data ?? []) as BusinessDocument[], error: error ? error.message : null };
}

// Insert (gets a new number) or update. Returns the saved document.
export async function saveDocument(
  doc: BusinessDocument,
  userId: string
): Promise<{ data: BusinessDocument | null; error: string | null }> {
  const payload = {
    doc_type: doc.doc_type,
    doc_date: doc.doc_date,
    recipient_title: doc.recipient_title,
    recipient_address: doc.recipient_address,
    for_text: doc.for_text,
    lines: doc.lines,
    tax_rate: doc.tax_rate,
    other_amount: doc.other_amount,
    intro: doc.intro,
    body: doc.body,
    total_text: doc.total_text,
    status: doc.status,
    source_offer_id: doc.source_offer_id ?? null,
    updated_at: new Date().toISOString(),
  };

  if (doc.id) {
    const { data, error } = await supabase
      .from("business_documents")
      .update(payload)
      .eq("id", doc.id)
      .select("*")
      .single();
    return { data: data as BusinessDocument | null, error: error ? error.message : null };
  }

  const { data: nr, error: nrError } = await supabase.rpc("next_business_document_number", { p_type: doc.doc_type });
  if (nrError || typeof nr !== "number") return { data: null, error: nrError?.message ?? "Keine Nummer erhalten" };

  // Placeholders like {nr} in footer lines are filled with the final number
  const lines = doc.lines.map((l) => ({ ...l, text: fillPlaceholders(l.text, nr, doc.doc_date) }));
  const { data, error } = await supabase
    .from("business_documents")
    .insert({ ...payload, lines, number: nr, created_by: userId })
    .select("*")
    .single();
  return { data: data as BusinessDocument | null, error: error ? error.message : null };
}

export async function deleteDocument(id: string): Promise<string | null> {
  const { error } = await supabase.from("business_documents").delete().eq("id", id);
  return error ? error.message : null;
}

export async function updateStatus(id: string, status: DocStatus): Promise<string | null> {
  const { error } = await supabase.from("business_documents").update({ status, updated_at: new Date().toISOString() }).eq("id", id);
  return error ? error.message : null;
}
