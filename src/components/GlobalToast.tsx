import { useEffect, useState } from "react";
import { subscribeNotify, type NotifyEvent } from "../lib/notify";
import "../styles/global-toast.css";

// Shows global notifications (e.g. "nicht gespeichert") on top of every page
export default function GlobalToast() {
  const [items, setItems] = useState<NotifyEvent[]>([]);

  useEffect(() => {
    return subscribeNotify((e) => {
      setItems((prev) => [...prev.slice(-2), e]);
      // errors stay longer - they matter
      const ms = e.type === "error" ? 8000 : 3000;
      window.setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== e.id)), ms);
    });
  }, []);

  if (items.length === 0) return null;

  return (
    <div className="global-toasts" role="status" aria-live="assertive">
      {items.map((t) => (
        <div key={t.id} className={`global-toast ${t.type}`}>
          <span>{t.message}</span>
          <button
            type="button"
            aria-label="Schließen"
            onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
