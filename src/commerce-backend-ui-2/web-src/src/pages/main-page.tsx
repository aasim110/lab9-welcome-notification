import { type FormEvent, useState } from "react";
import { DeliveryHistory } from "#web/components/delivery-history.tsx";

/** Customers menu page: look up delivery history by customer entity ID. */
export function MainPage() {
  const [customerId, setCustomerId] = useState<string | null>(null);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCustomerId(String(new FormData(event.currentTarget).get("customerId") ?? "").trim());
  }

  return (
    <main style={{ padding: "24px", overflowX: "auto" }}>
      <h1>Welcome Delivery History</h1>
      <form onSubmit={search}>
        <label htmlFor="customerId">Customer ID </label>
        <input id="customerId" name="customerId" inputMode="numeric" pattern="[1-9][0-9]*"
          title="Enter a numeric customer ID" required />
        <button type="submit">Show history</button>
      </form>
      {customerId && <DeliveryHistory key={customerId} customerId={customerId} />}
    </main>
  );
}
