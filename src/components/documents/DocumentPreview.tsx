import {
  computeTotals,
  formatDocDate,
  formatEuro,
  formatInvoiceNumber,
  fillPlaceholders,
  type BusinessDocument,
  type CompanyProfile,
} from "../../lib/business-documents";
import "../../styles/document-a4.css";

interface Props {
  doc: BusinessDocument;
  profile: CompanyProfile | null;
}

const MIN_INVOICE_ROWS = 15;

const lines = (text: string | undefined | null) => (text ?? "").split("\n");

// A4 page that reproduces the company's own invoice / offer layout.
// Used both for the on-screen preview and for printing.
export default function DocumentPreview({ doc, profile }: Props) {
  return doc.doc_type === "rechnung" ? <InvoicePage doc={doc} p={profile} /> : <OfferPage doc={doc} p={profile} />;
}

function InvoicePage({ doc, p }: { doc: BusinessDocument; p: CompanyProfile | null }) {
  const totals = computeTotals(doc);
  const rows = [...doc.lines];
  while (rows.length < MIN_INVOICE_ROWS) rows.push({ text: "", info: "", amount: null, bold: false });
  const website = (p?.website ?? "").replace(/^https?:\/\//i, "");

  return (
    <div className="a4-page invoice">
      <div className="inv-top">
        <div className="inv-logo">{p?.logo_text_invoice || "S.T.H"}</div>
        <div className="doc-kind">Rechnung</div>
      </div>

      <div className="inv-head">
        <div className="inv-recipient">
          {p?.tagline && <div className="inv-tagline">{p.tagline}</div>}
          {doc.recipient_title && <div className="inv-recipient-title">{doc.recipient_title}</div>}
          {lines(doc.recipient_address).map((l, i) => (
            <div key={i} className={i === lines(doc.recipient_address).length - 1 && l ? "inv-recipient-city" : ""}>
              {l || " "}
            </div>
          ))}
        </div>

        <div className="inv-meta">
          <div className="meta-label">DATUM:</div>
          <div>{formatDocDate(doc.doc_date, "rechnung")}</div>
          <div className="meta-label">RE.-NR.</div>
          <div>{formatInvoiceNumber(doc.number)}</div>
          <div className="meta-label meta-gap">FÜR:</div>
          <div className="meta-gap">
            {lines(doc.for_text).map((l, i) => (
              <div key={i}>{l || " "}</div>
            ))}
          </div>
          <div className="meta-label meta-gap">ABSENDER:</div>
          <div className="meta-gap">
            <div>{p?.owner_name}</div>
            <div>{p?.street}</div>
            <div>{p?.postal_city}</div>
            {p?.phone && <div>Tel.: {p.phone}</div>}
          </div>
        </div>
      </div>

      <table className="inv-table">
        <colgroup>
          <col style={{ width: "61%" }} />
          <col style={{ width: "14%" }} />
          <col style={{ width: "25%" }} />
        </colgroup>
        <thead>
          <tr>
            <th />
            <th />
            <th>BETRAG</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            // Rows without unit info use the first two columns for text (like the original)
            const wide = !r.info;
            return (
              <tr key={i}>
                <td className={r.bold ? "bold" : ""} colSpan={wide ? 2 : 1}>
                  {fillPlaceholders(r.text, doc.number, doc.doc_date) || " "}
                </td>
                {!wide && <td className="center">{r.info}</td>}
                <td className="center">{formatEuro(r.amount)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="inv-bottom">
        <div className="inv-contact">
          {p?.owner_name && <div className="small">Richten Sie Ihre Überweisung an {p.owner_name}</div>}
          <div className="small">Fragen bezüglich dieser Rechnung beantwortet Ihnen.</div>
          {p?.email && <div className="small">E-Mail: {p.email}</div>}
          {website && <div className="inv-web">WWW.{website.replace(/^www\./i, "")}</div>}
          {p?.thank_you_text && <div className="inv-thanks">{p.thank_you_text}</div>}
        </div>

        <table className="inv-totals">
          <tbody>
            <tr>
              <td className="tot-label">ZWISCHENSUMME</td>
              <td className="tot-val shaded">{formatEuro(totals.subtotal)}</td>
            </tr>
            <tr>
              <td className="tot-label">STEUERSATZ</td>
              <td className="tot-val left">{doc.tax_rate.toFixed(2).replace(".", ",")}%</td>
            </tr>
            <tr>
              <td />
              <td className="tot-val shaded">{formatEuro(totals.tax)}</td>
            </tr>
            <tr>
              <td className="tot-label">SONSTIGES</td>
              <td className="tot-val">{doc.other_amount ? formatEuro(doc.other_amount) : ""}</td>
            </tr>
            <tr>
              <td className="tot-label">ENDSUMME</td>
              <td className="tot-val shaded bold">{formatEuro(totals.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="inv-footer">
        <div>
          <div className="bold">Bankverbindung:</div>
          {p?.iban && <div>IBAN: {p.iban}</div>}
          {p?.bic && <div>BIC: {p.bic}</div>}
          {p?.bank_name && <div>{p.bank_name}</div>}
          {p?.tax_office && <div>Finanzamt {p.tax_office}</div>}
          {p?.tax_number && <div>Ust-Nr. {p.tax_number}</div>}
        </div>
        <div>
          <div className="bold">Geschäftsinhaber:</div>
          <div>{p?.owner_name}</div>
          <div>{p?.street}</div>
          <div>{p?.postal_city}</div>
          {(p?.phone_office || p?.phone) && <div>Tel.: {p?.phone_office || p?.phone}</div>}
        </div>
        <div>
          <div className="bold">Unterschrift:</div>
          <div className="sign-line">Auftraggeber:</div>
          <div className="sign-line">Auftragnehmer:</div>
        </div>
      </div>
    </div>
  );
}

function OfferPage({ doc, p }: { doc: BusinessDocument; p: CompanyProfile | null }) {
  const website = p?.website ?? "";
  return (
    <div className="a4-page offer">
      <div className="off-top">
        <div className="off-logo">{p?.logo_text_offer || "S.T.H Selbitz"}</div>
        <div className="doc-kind small-kind">Angebot</div>
      </div>

      <div className="off-date">
        <span className="meta-label">DATUM:</span>
        <span>{formatDocDate(doc.doc_date, "angebot")}</span>
      </div>

      <div className="off-head">
        <div className="off-recipient">
          {doc.recipient_title && <div>{doc.recipient_title}</div>}
          {lines(doc.recipient_address).map((l, i, arr) => (
            <div key={i} className={i === arr.length - 1 ? "small" : ""}>
              {l || " "}
            </div>
          ))}
        </div>
        <div className="off-company">
          {doc.for_text &&
            lines(doc.for_text).map((l, i) => (
              <div key={i} className={i > 0 ? "small" : ""}>
                {l}
              </div>
            ))}
          {p?.short_name && <div className="off-company-name">{p.short_name}</div>}
          {p?.email && <div className="link">{p.email}</div>}
          {website && <div className="link">{website}</div>}
          {p?.street && <div className="small">{p.street}</div>}
          {p?.postal_city && <div className="small">{p.postal_city}</div>}
          {p?.phone && <div className="small">Tel.: {p.phone}</div>}
        </div>
      </div>

      <div className="off-box">
        <div className="off-bar" />
        {doc.intro && <div className="off-intro">{doc.intro}</div>}
        <div className="off-body">
          {lines(doc.body).map((l, i) => (
            <div key={i}>{l || " "}</div>
          ))}
        </div>
        <div className="off-total">
          {lines(doc.total_text).map((l, i) => (
            <div key={i}>{l || " "}</div>
          ))}
        </div>
        <div className="off-sign-line" />

        <div className="off-bottom">
          <div>
            <div className="small">Mit freundlichen Grüßen</div>
            <div>Unterschrift:</div>
            <div>{p?.owner_name}</div>
          </div>
          <div>
            <div>Unterschrift:</div>
            <div className="bold off-owner-label">Geschäftsinhaber:</div>
            <div>{p?.owner_name}</div>
            <div>{p?.street}</div>
            <div>{p?.postal_city}</div>
            {p?.phone && <div>Tel.: {p.phone}</div>}
            {website && <div className="link">{website}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
