//! starknet-receipt-gate — PoC
//! ReceiptRegistry: one-time, expiring receipts keyed by a felt252 hash.
//! ReceiptGate: executes a *mock* payment only when the receipt is valid,
//! amount/payee match exactly, it is not expired and not used. Otherwise reverts.

pub mod registry;
pub mod gate;

pub use registry::{IReceiptRegistryDispatcher, IReceiptRegistryDispatcherTrait, Receipt};
pub use registry::{IReceiptRegistrySafeDispatcher, IReceiptRegistrySafeDispatcherTrait};
pub use gate::{IReceiptGateDispatcher, IReceiptGateDispatcherTrait};
pub use gate::{IReceiptGateSafeDispatcher, IReceiptGateSafeDispatcherTrait};
