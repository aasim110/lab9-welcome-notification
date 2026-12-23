import { defineConfig } from "@adobe/aio-commerce-lib-app/config";
import { MENU_CUSTOMERS } from "@adobe/aio-commerce-sdk/admin-ui/menu";

export default defineConfig({
  metadata: {
    id: "customer-welcome-notifier-lab9",
    displayName: "customer-welcome-notifier-lab9",
    description: "Notifies an external welcome service when a new Commerce customer account is created, ignoring later profile or address updates.",
    version: "1.2.0",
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
        fields: [{ name: "email" }, { name: "created_at" }, { name: "updated_at" }, { name: "id" }, { name: "entity_id" }],
        runtimeActions: ["customer-welcome/customer-welcome-handler"],
      }],
    }],
  },
  webhooks: [{
    label: "Block Disposable Email Domains",
    description: "Rejects new customer accounts using blocked email domains.",
    category: "validation",
    runtimeAction: "customer-welcome/block-disposable-email-domains",
    webhook: {
      webhook_method: "observer.customer_save_before",
      webhook_type: "before",
      batch_name: "customer_welcome",
      hook_name: "block_disposable_email_domains",
      method: "POST",
      required: false, // Fail open if Runtime fails or times out.
      timeout: 5000,
      fields: [
        { name: "customer_id", source: "data.customer.data_model.id" },
        { name: "customer_email", source: "data.customer.data_model.email" },
      ],
    },
  }],
  businessConfig: {
    schema: [{
      name: "webhook_capture_base_url",
      type: "url",
      label: "Webhook Capture Base URL",
      description: "Base URL for the simulated welcome notification capture service.",
      default: "https://aisenseapi.com/services/v1/webhook_capture",
    }, {
      name: "blocked_email_domains",
      type: "text",
      label: "Blocked Email Domains",
      description: "Comma-separated list of disposable email domains to block at registration.",
      default: "mailinator.com,tempmail.com,10minutemail.com",
    }],
  },
  installation: {
    customInstallationSteps: [{
      script: "./scripts/setup-database.js",
      name: "Set up welcome delivery history",
      description: "Creates the unique attempt index and the customer/event-time index.",
    }],
  },
  adminUi: {
    customer: {
      massActions: [{
        type: "view",
        id: "welcome-delivery-history",
        label: "Welcome Delivery History",
        title: "Welcome Delivery History",
        path: "#/delivery-history",
        selectionLimit: 1,
        aclProtected: true,
      }],
    },
    // This extension point cannot create a dedicated top-level "Customer Welcome" group.
    menu: {
      id: "customer_welcome_log",
      label: "Welcome Delivery History",
      description: "Welcome notification delivery attempts for a customer.",
      parentMenu: MENU_CUSTOMERS,
      aclProtected: true,
    },
  },
});
