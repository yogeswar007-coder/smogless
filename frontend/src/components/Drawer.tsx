/**
 * A side drawer for everything that is one tap away rather than on screen:
 * today's air, arriving by a set time, indoor places, and the numbers behind
 * an answer. It slides over the right of the map (a sheet from the bottom on
 * phones) and leaves the map usable, so it isn't modal.
 *
 * Focus moves into it on open and back to whatever opened it on close; Escape
 * closes it unless a dialog inside it is open (that Escape is the dialog's).
 */
import "./Drawer.css";
import { useEffect, useId, useRef, type ReactNode } from "react";

/** What can be open in the side drawer: today's air or calendar from the shell, the rest from an answer. */
export type DrawerId = "today" | "calendar" | "arrive" | "indoor" | "details";

interface DrawerProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

export default function Drawer({ title, onClose, children }: DrawerProps) {
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
      close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <aside ref={ref} className="drawer" role="dialog" aria-labelledby={titleId} tabIndex={-1}>
      <header className="drawer-head">
        <h2 id={titleId} className="drawer-title">
          {title}
        </h2>
        <button type="button" className="drawer-close" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <div className="drawer-body">{children}</div>
    </aside>
  );
}
