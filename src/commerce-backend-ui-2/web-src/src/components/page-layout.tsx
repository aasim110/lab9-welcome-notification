import type { ReactNode } from "react";
import { style } from "@react-spectrum/s2/style" with { type: "macro" };

/** Shared page frame: title, one-line explanation, optional action on the right. */
export function PageLayout({ action, children }: { action?: ReactNode; children: ReactNode }) {
  return (
    <main
      className={style({
        boxSizing: "border-box",
        maxWidth: 1200,
        marginX: "auto",
        padding: { default: 16, sm: 32 },
        display: "flex",
        flexDirection: "column",
        gap: 24,
      })}
    >
      <header className={style({ display: "flex", justifyContent: "space-between", alignItems: "start", gap: 16 })}>
        <div>
          <h1 className={style({ font: "heading-lg", margin: 0 })}>Welcome Delivery History</h1>
          <p className={style({ font: "body", color: "neutral-subdued", margin: 0, marginTop: 4 })}>
            See whether a customer’s welcome message was sent, and why if it wasn’t.
          </p>
        </div>
        {action}
      </header>
      {children}
    </main>
  );
}
