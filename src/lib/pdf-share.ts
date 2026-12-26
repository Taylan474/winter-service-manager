// Deliver a generated PDF to the user in a way that also works inside the
// installed app (PWA) on phones.
//
// window.open() + print() leaves the standalone app on phones and nothing
// happens, so we never open new windows here:
// - Phones/tablets: open the system share sheet with the PDF file
//   (save to files, WhatsApp, mail, print, ...).
// - Everything else (or when sharing is not supported): normal file download.
import type jsPDF from "jspdf";

export type PdfDeliveryMode = "auto" | "download";
export type PdfDeliveryResult = "shared" | "downloaded" | "cancelled";

function isTouchDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: coarse)").matches;
}

function makeFile(blob: Blob, filename: string): File | null {
  try {
    return new File([blob], filename, { type: "application/pdf" });
  } catch {
    return null;
  }
}

// True when the share sheet can receive a PDF file on this device.
export function canSharePdf(): boolean {
  if (!isTouchDevice()) return false;
  if (typeof navigator === "undefined" || typeof navigator.canShare !== "function") return false;
  const probe = makeFile(new Blob([""], { type: "application/pdf" }), "test.pdf");
  if (!probe) return false;
  try {
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser time to start the download before freeing the blob
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Must be called directly from a click handler (no await before it),
// otherwise browsers block the share sheet.
export async function deliverPdf(
  doc: jsPDF,
  filename: string,
  title: string,
  mode: PdfDeliveryMode = "auto"
): Promise<PdfDeliveryResult> {
  const blob = doc.output("blob");

  if (mode === "auto" && canSharePdf()) {
    const file = makeFile(blob, filename);
    if (file) {
      try {
        await navigator.share({ files: [file], title });
        return "shared";
      } catch (err) {
        // User closed the share sheet: do nothing
        if (err instanceof DOMException && err.name === "AbortError") return "cancelled";
        // Any other share error: fall back to a normal download
      }
    }
  }

  downloadBlob(blob, filename);
  return "downloaded";
}
