//! starknet-receipt-gate — PoC
//! ReceiptRegistry: one-time, expiring receipts keyed by a felt252 hash.
//! ReceiptGate: moves a REAL ERC-20 amount (transfer_from payer -> payee, after the payer
//! approved the gate) only when the receipt is valid, amount/payee match exactly, it is not
//! expired and not used. Otherwise reverts and no tokens move.
//! MockERC20: minimal synthetic ERC-20 used on snforge / devnet.

pub mod registry;
pub mod gate;
pub mod token;

pub use registry::{IReceiptRegistryDispatcher, IReceiptRegistryDispatcherTrait, Receipt};
pub use registry::{IReceiptRegistrySafeDispatcher, IReceiptRegistrySafeDispatcherTrait};
pub use gate::{IReceiptGateDispatcher, IReceiptGateDispatcherTrait};
pub use gate::{IReceiptGateSafeDispatcher, IReceiptGateSafeDispatcherTrait};
pub use token::{IERC20Dispatcher, IERC20DispatcherTrait};
