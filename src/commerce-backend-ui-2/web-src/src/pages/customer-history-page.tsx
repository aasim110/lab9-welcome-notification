import { useHostConnection, useMassActionContext } from "@adobe/aio-commerce-lib-admin-ui/web";
import { DeliveryHistory } from "#web/components/delivery-history.tsx";

/** Opened from the customer grid for one selected customer. */
export function CustomerHistoryPage() {
  const { data, error: contextError } = useMassActionContext();
  const { actions, error: hostError } = useHostConnection();
  if (contextError) throw contextError;
  if (hostError) throw hostError;

  const [customerId] = data.selectedIds;
  const valid = data.selectedIds.length === 1 && /^[1-9][0-9]*$/.test(customerId);

  return (
    <main style={{ padding: "24px", overflowX: "auto" }}>
      <h1>Welcome Delivery History</h1>
      {valid ? <DeliveryHistory customerId={customerId} /> : <p role="alert">Select exactly one customer.</p>}
      <p><button type="button" onClick={() => void actions.close()}>Close</button></p>
    </main>
  );
}
