/**
 * A tiny queue for Splitt's own "Are you sure?" and notice boxes.
 * Screens call confirm()/notifyUser() from components/ui; the <DialogHost> in the root layout shows them
 * one at a time, in Splitt's style, on the web and on phones alike.
 */
export type DialogRequest = {
  title: string;
  message?: string;
  okLabel: string;
  /** Hidden for a plain notice (only the OK button is shown). */
  cancelLabel?: string;
  destructive?: boolean;
  resolve: (ok: boolean) => void;
};

let queue: DialogRequest[] = [];
const listeners = new Set<(current: DialogRequest | null) => void>();

const emit = () => listeners.forEach((l) => l(queue[0] ?? null));

export function openDialog(req: DialogRequest) {
  queue = [...queue, req];
  if (queue.length === 1) emit();
}

/** Closes the box on screen with the given answer and shows the next one waiting, if any. */
export function answerDialog(ok: boolean) {
  const [current, ...rest] = queue;
  if (!current) return;
  queue = rest;
  current.resolve(ok);
  emit();
}

export function subscribeDialog(listener: (current: DialogRequest | null) => void) {
  listeners.add(listener);
  listener(queue[0] ?? null);
  return () => { listeners.delete(listener); };
}

/** True while a DialogHost is mounted; before that (very early start-up) boxes fall back to the system ones. */
export const dialogHostReady = () => listeners.size > 0;
