import { useEffect, useState } from "react";
import { useIms } from "@adobe/aio-commerce-lib-admin-ui/web";
import { Button } from "@react-spectrum/s2/Button";
import { Content, Heading, IllustratedMessage } from "@react-spectrum/s2/IllustratedMessage";
import { InlineAlert } from "@react-spectrum/s2/InlineAlert";
import { ProgressCircle } from "@react-spectrum/s2/ProgressCircle";
import { StatusLight } from "@react-spectrum/s2/StatusLight";
import { Cell, Column, Row, TableBody, TableHeader, TableView } from "@react-spectrum/s2/TableView";
import EmailIllustration from "@react-spectrum/s2/illustrations/linear/MailOpen";
import { style } from "@react-spectrum/s2/style" with { type: "macro" };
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

const STATUS = {
  received: { label: "In progress", variant: "notice" },
  delivered: { label: "Delivered", variant: "positive" },
  failed: { label: "Failed", variant: "negative" },
} as const;

/** Plain-language text for the fixed error vocabulary of customer-welcome-handler. */
const ERRORS: Record<string, string> = {
  timeout: "The welcome service took too long to respond",
  upstream_unavailable: "The welcome service was unavailable",
  upstream_rejected: "The welcome service rejected the request",
  invalid_upstream_response: "The welcome service sent an unexpected response",
  state_unavailable: "The app’s storage was unavailable",
};

const UTC_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC",
});

function formatUtc(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : UTC_FORMAT.format(date);
}

/** Newest-first delivery attempts for one customer. The action returns no names, emails or payloads. */
export function DeliveryHistory({ customerId }: { customerId: string }) {
  const { data, error: imsError } = useIms();
  const [result, setResult] = useState<LoadState>({ state: "loading", attempts: [], nextCursor: null });
  // A new object always triggers a request, so the same page can be retried or refreshed.
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null });
  const token = data?.imsToken;
  const orgId = data?.imsOrgId;

  useEffect(() => {
    if (!token || !orgId) return;
    const controller = new AbortController();
    const { cursor } = request;

    async function load() {
      setResult((previous) => ({ ...previous, state: "loading" }));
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
        const page: Attempt[] = body.attempts;
        const pageIds = new Set(page.map((attempt) => attempt.attemptId));
        setResult((previous) => ({
          state: "ready",
          // A renewed token reloads the current page, so drop rows that are already shown.
          attempts: cursor
            ? [...previous.attempts.filter((attempt) => !pageIds.has(attempt.attemptId)), ...page]
            : page,
          nextCursor: body.nextCursor ?? null,
        }));
      } catch {
        if (!controller.signal.aborted) setResult((previous) => ({ ...previous, state: "error" }));
      }
    }
    void load();
    return () => controller.abort();
  }, [token, orgId, customerId, request]);

  if (imsError) {
    return (
      <InlineAlert variant="negative">
        <Heading>Couldn’t confirm your sign-in</Heading>
        <Content>Reload the page and try again.</Content>
      </InlineAlert>
    );
  }

  const { state, attempts, nextCursor } = result;
  const isLoading = state === "loading";

  return (
    <section aria-labelledby="history-title" className={style({ display: "flex", flexDirection: "column", gap: 16 })}>
      <div className={style({ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16 })}>
        <div>
          <h2 id="history-title" className={style({ font: "heading-sm", margin: 0 })}>Customer {customerId}</h2>
          {attempts.length > 0 && (
            <p className={style({ font: "body-sm", color: "neutral-subdued", margin: 0, marginTop: 4 })}>
              {attempts.length} {attempts.length === 1 ? "attempt" : "attempts"} shown, newest first
            </p>
          )}
        </div>
        <Button variant="secondary" isDisabled={isLoading} onPress={() => setRequest({ cursor: null })}>Refresh</Button>
      </div>

      {state === "error" && (
        <InlineAlert variant="negative">
          <Heading>Couldn’t load delivery history</Heading>
          <Content>
            {attempts.length > 0
              ? "The list below may be out of date or incomplete. "
              : "This is an error. It doesn’t mean the customer has no history. "}
            Select Refresh to try again.
          </Content>
        </InlineAlert>
      )}

      {isLoading && attempts.length === 0 && (
        <div role="status" className={style({ display: "flex", justifyContent: "center", paddingY: 64 })}>
          <ProgressCircle isIndeterminate size="L" aria-label="Loading delivery history" />
        </div>
      )}

      {state === "ready" && attempts.length === 0 && (
        <IllustratedMessage styles={style({ marginX: "auto", marginY: 40 })}>
          <EmailIllustration />
          <Heading>No welcome delivery attempts yet</Heading>
          <Content>New registrations usually appear within a minute.</Content>
        </IllustratedMessage>
      )}

      {attempts.length > 0 && (
        <TableView
          aria-label={`Welcome delivery attempts for customer ${customerId}, newest first`}
          overflowMode="wrap"
          styles={style({ width: "full", maxHeight: 560 })}
        >
          <TableHeader>
            <Column id="event" isRowHeader minWidth={210}>Event time (UTC)</Column>
            <Column id="status" minWidth={130}>Status</Column>
            <Column id="completed" minWidth={210}>Completed (UTC)</Column>
            <Column id="capture" minWidth={220}>Capture ID</Column>
            <Column id="details" minWidth={220}>Details</Column>
          </TableHeader>
          <TableBody>
            {attempts.map((attempt) => (
              <Row key={attempt.attemptId} id={attempt.attemptId}>
                <Cell>{formatUtc(attempt.eventAt)}</Cell>
                <Cell textValue={STATUS[attempt.status]?.label ?? attempt.status}>
                  <StatusLight variant={STATUS[attempt.status]?.variant ?? "neutral"}>
                    {STATUS[attempt.status]?.label ?? attempt.status}
                  </StatusLight>
                </Cell>
                <Cell>{formatUtc(attempt.completedAt)}</Cell>
                <Cell>{attempt.captureId ?? "—"}</Cell>
                <Cell>{attempt.errorCategory ? ERRORS[attempt.errorCategory] ?? attempt.errorCategory : "—"}</Cell>
              </Row>
            ))}
          </TableBody>
        </TableView>
      )}

      {nextCursor && attempts.length > 0 && (
        <div className={style({ display: "flex", justifyContent: "center" })}>
          <Button variant="secondary" isPending={isLoading} onPress={() => setRequest({ cursor: nextCursor })}>
            Load older attempts
          </Button>
        </div>
      )}
    </section>
  );
}
