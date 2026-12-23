import { useEffect, useState } from "react";
import { useIms } from "@adobe/aio-commerce-lib-admin-ui/web";
import actionUrls from "#web/config.json";

type LogEntry = {
  entityId: number;
  createdAt: string;
  sentAt: string;
  status: "sent" | "skipped" | "failed";
  maskedEmail: string;
};

type LoadState = { state: "loading" | "error" | "ready"; entries: LogEntry[] };

/** Customer Welcome Log menu index page. Only masked email addresses are displayed. */
export function MainPage() {
  const { data, error: imsError } = useIms();
  const [result, setResult] = useState<LoadState>({ state: "loading", entries: [] });
  const token = data?.imsToken;
  const orgId = data?.imsOrgId;

  useEffect(() => {
    if (!token || !orgId || imsError) return;
    const controller = new AbortController();
    setResult({ state: "loading", entries: [] });

    async function loadLog() {
      try {
        const response = await fetch(actionUrls["customer-welcome/get-welcome-log"], {
          headers: { authorization: `Bearer ${token}`, "x-gw-ims-org-id": orgId! },
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Unable to fetch welcome log");
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || !("entries" in body) ||
            !Array.isArray(body.entries)) throw new Error("Invalid welcome log response");
        if (!controller.signal.aborted) setResult({ state: "ready", entries: (body.entries as LogEntry[]).slice(0, 50) });
      } catch {
        if (!controller.signal.aborted) setResult({ state: "error", entries: [] });
      }
    }
    void loadLog();
    return () => controller.abort();
  }, [token, orgId, imsError]);

  return (
    <main style={{ padding: "24px", overflowX: "auto" }}>
      <h1>Customer Welcome Log</h1>
      <p>Last 50 welcome-notification outcomes.</p>
      {imsError ? <p role="alert">Unable to authenticate the welcome log.</p> :
        result.state === "loading" ? <p role="status">Loading welcome log…</p> :
        result.state === "error" ? <p role="alert">Unable to load welcome log. Please try again later.</p> :
        result.entries.length === 0 ? <p>No welcome notifications yet.</p> :
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead>
            <tr>
              <th scope="col">Customer entity_id</th>
              <th scope="col">Email (masked)</th>
              <th scope="col">created_at</th>
              <th scope="col">Sent time</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {result.entries.map((entry, index) => (
              <tr key={`${entry.entityId}-${entry.sentAt}-${index}`}>
                <td>{entry.entityId}</td>
                <td>{entry.maskedEmail}</td>
                <td>{entry.createdAt}</td>
                <td>{entry.sentAt}</td>
                <td>{entry.status}</td>
              </tr>
            ))}
          </tbody>
        </table>}
    </main>
  );
}
