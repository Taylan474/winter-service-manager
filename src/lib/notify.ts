// Tiny global notification bus (shown by <GlobalToast /> in App.tsx)

export type NotifyType = "error" | "success" | "info";
export interface NotifyEvent {
  id: number;
  type: NotifyType;
  message: string;
}

type Listener = (e: NotifyEvent) => void;
const listeners = new Set<Listener>();
let counter = 0;

export function notify(message: string, type: NotifyType = "info"): void {
  const e = { id: ++counter, type, message };
  listeners.forEach((l) => l(e));
}

export function notifyError(message: string): void {
  notify(message, "error");
}

export function subscribeNotify(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
