import { defineConfig } from "@adobe/aio-commerce-lib-app/config";

export default defineConfig({
  metadata: {
    id: "customer-welcome-notifier-lab9",
    displayName: "customer-welcome-notifier-lab9",
    description: "Notifies an external welcome service when a new Commerce customer account is created, ignoring later profile or address updates.",
    version: "1.0.0",
    upgradeMode: "manual",
  },
  eventing: {
    commerce: [{
      provider: {
        label: "Customer Welcome Events",
        description: "Handles saved Commerce customer accounts for welcome notifications.",
      },
      events: [{
        name: "observer.customer_save_commit_after",
        label: "Customer Saved",
        description: "Checks whether a saved customer is new and sends a welcome notification.",
        fields: [{ name: "email" }, { name: "created_at" }, { name: "updated_at" }],
        runtimeActions: ["customer-welcome/customer-welcome-handler"],
      }],
    }],
  },
  businessConfig: {
    schema: [{
      name: "webhook_capture_base_url",
      type: "url",
      label: "Webhook Capture Base URL",
      description: "Base URL for the simulated welcome notification capture service.",
      default: "https://aisenseapi.com/services/v1/webhook_capture",
    }],
  },
});
