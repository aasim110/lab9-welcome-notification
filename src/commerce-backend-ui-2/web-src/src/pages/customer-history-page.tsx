import { useHostConnection, useMassActionContext } from "@adobe/aio-commerce-lib-admin-ui/web";
import { Button } from "@react-spectrum/s2/Button";
import { Content, Heading, InlineAlert } from "@react-spectrum/s2/InlineAlert";
import { DeliveryHistory } from "#web/components/delivery-history.tsx";
import { PageLayout } from "#web/components/page-layout.tsx";

/** Opened from the customer grid for one selected customer. */
export function CustomerHistoryPage() {
  const { data, error: contextError } = useMassActionContext();
  const { actions, error: hostError } = useHostConnection();
  if (contextError) throw contextError;
  if (hostError) throw hostError;

  const [customerId] = data.selectedIds;
  const valid = data.selectedIds.length === 1 && /^[1-9][0-9]*$/.test(customerId);

  return (
    <PageLayout action={<Button variant="secondary" onPress={() => void actions.close()}>Close</Button>}>
      {valid ? (
        <DeliveryHistory customerId={customerId} />
      ) : (
        <InlineAlert variant="notice">
          <Heading>Select one customer</Heading>
          <Content>Close this page, select exactly one customer in the grid, and try again.</Content>
        </InlineAlert>
      )}
    </PageLayout>
  );
}
