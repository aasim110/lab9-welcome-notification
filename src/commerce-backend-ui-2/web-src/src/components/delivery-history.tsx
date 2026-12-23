import { useEffect, useState } from "react";
import { useIms } from "@adobe/aio-commerce-lib-admin-ui/web";
import actionUrls from "#web/config.json";

type Attempt = {
  attemptId: string;
  status: "received" | "delivered" | "failed";
  eventAt: string;
  completedAt: string | null;
  captureId: string | null;
  errorCategory: string | null;
};

type LoadState = { state: "loading" | "error" | "ready"; attempts: Attempt[]; nextCursor: string | null };

const LOADING: LoadState = { state: "loading", attempts: [], nextCursor: null };

/** Newest-first delivery attempts for one customer. The action returns no names, emails or payloads. */
export function DeliveryHistory({ customerId }: { customerId: string }) {
  const { data, error: imsError } = useIms();
  const [result, setResult] = useState<LoadState>(LOADING);
  const [cursor, setCursor] = useState<string | null>(null);
  const token = data?.imsToken;
  const orgId = data?.imsOrgId;

  useEffect(() => {
    if (!token || !orgId) return;
    const controller = new AbortController();

    async function load() {
      try {
        const url = new URL(actionUrls["customer-welcome/get-delivery-history"]);
        url.searchParams.set("customerId", customerId);
        if (cursor) url.searchParams.set("cursor", cursor);
        const response = await fetch(url, {
          headers: { authorization: `Bearer ${token}`, "x-gw-ims-org-id": orgId! },
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("History request failed");
        const body = await response.json();
        if (!Array.isArray(body?.attempts)) throw new Error("Invalid history response");
        if (controller.signal.aborted) return;
        setResult((previous) => ({
          state: "ready",
          attempts: cursor ? [...previous.attempts, ...body.attempts] : body.attempts,
          nextCursor: body.nextCursor ?? null,
        }));
      } catch {
        if (!controller.signal.aborted) setResult({ state: "error", attempts: [], nextCursor: null });
      }
    }
    void load();
    return () => controller.abort();
  }, [token, orgId, customerId, cursor]);

  if (imsError) return <p role="alert">Unable to authenticate. Reload the page and try again.</p>;
  if (result.state === "loading") return <p role="status">Loading delivery history…</p>;
  if (result.state === "error") {
    return <p role="alert">Unable to load delivery history. This is an error, not an empty history.</p>;
  }
  if (result.attempts.length === 0) return <p>No welcome delivery attempts yet for customer {customerId}.</p>;

  return (
    <>
      <table style={{ borderCollapse: "collapse", width: "100%", textAlign: "left" }}>
        <caption>Welcome delivery attempts for customer {customerId}, newest first</caption>
        <thead>
          <tr>
            <th scope="col">Event time (UTC)</th>
            <th scope="col">Status</th>
            <th scope="col">Completed (UTC)</th>
            <th scope="col">Capture ID</th>
            <th scope="col">Error category</th>
          </tr>
        </thead>
        <tbody>
          {result.attempts.map((attempt) => (
            <tr key={attempt.attemptId}>
              <td>{attempt.eventAt}</td>
              <td>{attempt.status}</td>
              <td>{attempt.completedAt ?? "—"}</td>
              <td>{attempt.captureId ?? "—"}</td>
              <td>{attempt.errorCategory ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.nextCursor && (
        <button type="button" onClick={() => setCursor(result.nextCursor)}>Load older attempts</button>
      )}
    </>
  );
}
