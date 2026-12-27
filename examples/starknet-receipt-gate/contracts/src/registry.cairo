use starknet::ContractAddress;

#[derive(Copy, Drop, Serde, starknet::Store, PartialEq, Debug)]
pub struct Receipt {
    pub amount: u256,
    pub payee: ContractAddress,
    pub expires_at: u64,
    pub exists: bool,
    pub used: bool,
}

#[starknet::interface]
pub trait IReceiptRegistry<TContractState> {
    /// Owner-only. Rejects re-registration of an existing hash.
    fn record_receipt(
        ref self: TContractState,
        receipt_hash: felt252,
        amount: u256,
        payee: ContractAddress,
        expires_at: u64,
    );
    /// true iff registered, not used and now < expires_at.
    fn is_valid(self: @TContractState, receipt_hash: felt252, now: u64) -> bool;
    fn get_receipt(self: @TContractState, receipt_hash: felt252) -> Receipt;
    /// Gate-only, succeeds once per receipt.
    fn mark_used(ref self: TContractState, receipt_hash: felt252);
    /// Owner-only, one-time wiring of the gate allowed to call mark_used.
    fn set_gate(ref self: TContractState, gate: ContractAddress);
    fn owner(self: @TContractState) -> ContractAddress;
    fn gate(self: @TContractState) -> ContractAddress;
}

#[starknet::contract]
pub mod ReceiptRegistry {
    use core::num::traits::Zero;
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{ContractAddress, get_caller_address};
    use super::Receipt;

    #[storage]
    struct Storage {
        owner: ContractAddress,
        gate: ContractAddress,
        receipts: Map<felt252, Receipt>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        ReceiptRecorded: ReceiptRecorded,
        ReceiptUsed: ReceiptUsed,
    }

    #[derive(Drop, starknet::Event)]
    pub struct ReceiptRecorded {
        #[key]
        pub receipt_hash: felt252,
        pub amount: u256,
        pub payee: ContractAddress,
        pub expires_at: u64,
    }

    #[derive(Drop, starknet::Event)]
    pub struct ReceiptUsed {
        #[key]
        pub receipt_hash: felt252,
    }

    #[constructor]
    fn constructor(ref self: ContractState, owner: ContractAddress) {
        self.owner.write(owner);
    }

    #[abi(embed_v0)]
    impl RegistryImpl of super::IReceiptRegistry<ContractState> {
        fn record_receipt(
            ref self: ContractState,
            receipt_hash: felt252,
            amount: u256,
            payee: ContractAddress,
            expires_at: u64,
        ) {
            assert(get_caller_address() == self.owner.read(), 'NOT_OWNER');
            assert(receipt_hash != 0, 'ZERO_HASH');
            assert(!self.receipts.read(receipt_hash).exists, 'ALREADY_REGISTERED');
            self
                .receipts
                .write(
                    receipt_hash,
                    Receipt { amount, payee, expires_at, exists: true, used: false },
                );
            self.emit(ReceiptRecorded { receipt_hash, amount, payee, expires_at });
        }

        fn is_valid(self: @ContractState, receipt_hash: felt252, now: u64) -> bool {
            let r = self.receipts.read(receipt_hash);
            r.exists && !r.used && now < r.expires_at
        }

        fn get_receipt(self: @ContractState, receipt_hash: felt252) -> Receipt {
            self.receipts.read(receipt_hash)
        }

        fn mark_used(ref self: ContractState, receipt_hash: felt252) {
            assert(get_caller_address() == self.gate.read(), 'NOT_GATE');
            let mut r = self.receipts.read(receipt_hash);
            assert(r.exists, 'UNKNOWN_RECEIPT');
            assert(!r.used, 'RECEIPT_USED');
            r.used = true;
            self.receipts.write(receipt_hash, r);
            self.emit(ReceiptUsed { receipt_hash });
        }

        fn set_gate(ref self: ContractState, gate: ContractAddress) {
            assert(get_caller_address() == self.owner.read(), 'NOT_OWNER');
            assert(self.gate.read().is_zero(), 'GATE_ALREADY_SET');
            self.gate.write(gate);
        }

        fn owner(self: @ContractState) -> ContractAddress {
            self.owner.read()
        }

        fn gate(self: @ContractState) -> ContractAddress {
            self.gate.read()
        }
    }
}
