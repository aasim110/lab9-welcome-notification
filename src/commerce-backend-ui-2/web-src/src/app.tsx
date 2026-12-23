import { createExtensionApp } from "@adobe/aio-commerce-lib-admin-ui/web";
import "@react-spectrum/s2/page.css";

import config from "#app.commerce.config";
import { CustomerHistoryPage } from "#web/pages/customer-history-page.tsx";
import { MainPage } from "#web/pages/main-page.tsx";

createExtensionApp({
  menu: <MainPage />,
  routes: [{ path: "/delivery-history", element: <CustomerHistoryPage /> }],
  metadata: {
    extensionId: config.metadata.id,
  },
});
