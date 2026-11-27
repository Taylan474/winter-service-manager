import { notifyError } from "./notify";

// Result shape of supabase-js calls
interface SupabaseResult {
  error: { message: string } | null;
}

const NETWORK_PATTERNS = [/fetch/i, /network/i, /timeout/i, /load failed/i, /connection/i];

function isNetworkError(message: string | undefined): boolean {
  if (!message) return false;
  return NETWORK_PATTERNS.some((p) => p.test(message));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Wait until the device is online again (max `maxMs`)
function waitForOnline(maxMs: number): Promise<void> {
  if (typeof navigator === "undefined" || navigator.onLine) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener("online", done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, maxMs);
    window.addEventListener("online", done);
  });
}

/**
 * Runs a Supabase write and retries on network problems (bad mobile signal).
 * On final failure a clear error message is shown to the user, so nobody thinks
 * something was saved when it was not.
 *
 * @param label  what is being saved, e.g. "Status von Breslaustraße 2"
 * @param run    function that performs the supabase call
 */
export async function safeWrite<T extends SupabaseResult>(
  label: string,
  run: () => PromiseLike<T>,
  attempts = 3
): Promise<T> {
  let last: T | null = null;
  for (let i = 0; i < attempts; i++) {
    await waitForOnline(15000);
    try {
      last = await run();
    } catch (err) {
      last = { error: { message: err instanceof Error ? err.message : String(err) } } as T;
    }
    if (!last.error) return last;
    // Only retry network problems - permission/validation errors won't fix themselves
    if (!isNetworkError(last.error.message) && navigator.onLine) break;
    await sleep(1000 * (i + 1));
  }
  const offline = typeof navigator !== "undefined" && !navigator.onLine;
  notifyError(
    offline
      ? `${label} wurde NICHT gespeichert – kein Internet. Bitte nochmal versuchen, sobald du Netz hast.`
      : `${label} wurde NICHT gespeichert: ${last?.error?.message ?? "Unbekannter Fehler"}`
  );
  return last as T;
}
