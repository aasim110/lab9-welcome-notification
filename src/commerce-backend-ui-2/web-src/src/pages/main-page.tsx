import { type FormEvent, useState } from "react";
import { Button } from "@react-spectrum/s2/Button";
import { Content, Heading, IllustratedMessage } from "@react-spectrum/s2/IllustratedMessage";
import { TextField } from "@react-spectrum/s2/TextField";
import Search from "@react-spectrum/s2/illustrations/linear/Search";
import { style } from "@react-spectrum/s2/style" with { type: "macro" };
import { DeliveryHistory } from "#web/components/delivery-history.tsx";
import { PageLayout } from "#web/components/page-layout.tsx";

/** Customers menu page: look up delivery history by customer entity ID. */
export function MainPage() {
  const [input, setInput] = useState("");
  const [isInvalid, setInvalid] = useState(false);
  const [customerId, setCustomerId] = useState<string | null>(null);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = input.trim();
    const valid = /^[1-9][0-9]*$/.test(id);
    setInvalid(!valid);
    if (valid) setCustomerId(id);
  }

  return (
    <PageLayout>
      <form
        noValidate
        onSubmit={search}
        className={style({ display: "flex", flexWrap: "wrap", alignItems: "start", columnGap: 12, rowGap: 8 })}
      >
        <TextField
          label="Customer ID"
          description="Shown in the ID column of Customers > All Customers."
          errorMessage="Enter a customer ID using numbers only, for example 123."
          inputMode="numeric"
          autoComplete="off"
          isInvalid={isInvalid}
          value={input}
          onChange={(value) => { setInput(value); setInvalid(false); }}
          styles={style({ width: 320 })}
        />
        <div className={style({ paddingTop: "[30px]" })}>
          <Button type="submit" variant="accent">Show history</Button>
        </div>
      </form>
      {customerId ? (
        <DeliveryHistory key={customerId} customerId={customerId} />
      ) : (
        <IllustratedMessage styles={style({ marginX: "auto", marginY: 40 })}>
          <Search />
          <Heading>Look up a customer</Heading>
          <Content>Enter a customer ID to see their welcome delivery attempts.</Content>
        </IllustratedMessage>
      )}
    </PageLayout>
  );
}
