// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { ProtocolSettings, createNativeAdmin } from "cuefinance-off-chain";
//
// Node-only helpers (reading the blueprint from disk, building a wallet from
// environment variables, persisting the Settings deployment) live behind the
// "cuefinance-off-chain/node" subpath so they never reach a browser
// bundle.
export {
  spendingPeriodStateToData,
  walletDatumToData,
  walletDepositParts,
  type WalletConfig,
  type WalletDatum,
} from "@contracts-library/meshjs";

export * from "./approval-policy.js";
export * from "./contract.js";
export * from "./invoice-escrow.js";
export * from "./invoices.js";
export * from "./migration.js";
export * from "./native-admin.js";
export * from "./settings-admin.js";
export * from "./payment-requests.js";
export * from "./settings.js";
export * from "./team-policy.js";
export * from "./team-admin.js";
export * from "./team-settings.js";
export * from "./team-wallet.js";
