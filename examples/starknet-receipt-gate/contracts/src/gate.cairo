use starknet::ContractAddress;

#[starknet::interface]
pub trait IReceiptGate<TContractState> {
    /// AA `__validate__`-style pre-check (view). Returns 'PASS' or a BLOCK reason code.
    fn validate_payment(
        self: @TContractState, receipt_hash: felt252, amount: u256, payee: ContractAddress,
    ) -> felt252;
    /// Executes the mock payment only if validate_payment == 'PASS'; otherwise reverts
    /// with the reason code. Consumes the receipt (one-time use).
    fn pay(ref self: TContractState, receipt_hash: felt252, amount: u256, payee: ContractAddress);
    /// Mock ledger: total credited to a payee.
    fn paid_to(self: @TContractState, payee: ContractAddress) -> u256;
    /// Mock ledger: total moved by this gate.
    fn total_paid(self: @TContractState) -> u256;
}

#[starknet::contract]
pub mod ReceiptGate {
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{ContractAddress, get_block_timestamp};
    use crate::registry::{IReceiptRegistryDispatcher, IReceiptRegistryDispatcherTrait};

    #[storage]
    struct Storage {
        registry: ContractAddress,
        paid: Map<ContractAddress, u256>,
        total_paid: u256,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        MockPayment: MockPayment,
    }

    #[derive(Drop, starknet::Event)]
    pub struct MockPayment {
        #[key]
        pub receipt_hash: felt252,
        pub payee: ContractAddress,
        pub amount: u256,
    }

    #[constructor]
    fn constructor(ref self: ContractState, registry: ContractAddress) {
        self.registry.write(registry);
    }

    fn check(
        self: @ContractState, receipt_hash: felt252, amount: u256, payee: ContractAddress,
    ) -> felt252 {
        let reg = IReceiptRegistryDispatcher { contract_address: self.registry.read() };
        let r = reg.get_receipt(receipt_hash);
        if !r.exists {
            return 'UNKNOWN_RECEIPT';
        }
        if r.used {
            return 'RECEIPT_USED';
        }
        if get_block_timestamp() >= r.expires_at {
            return 'RECEIPT_EXPIRED';
        }
        if r.amount != amount {
            return 'AMOUNT_MISMATCH';
        }
        if r.payee != payee {
            return 'PAYEE_MISMATCH';
        }
        'PASS'
    }

    #[abi(embed_v0)]
    impl GateImpl of super::IReceiptGate<ContractState> {
        fn validate_payment(
            self: @ContractState, receipt_hash: felt252, amount: u256, payee: ContractAddress,
        ) -> felt252 {
            check(self, receipt_hash, amount, payee)
        }

        fn pay(
            ref self: ContractState, receipt_hash: felt252, amount: u256, payee: ContractAddress,
        ) {
            let verdict = check(@self, receipt_hash, amount, payee);
            assert(verdict == 'PASS', verdict);
            // consume first (checks-effects-interactions), then move mock funds
            IReceiptRegistryDispatcher { contract_address: self.registry.read() }
                .mark_used(receipt_hash);
            self.paid.write(payee, self.paid.read(payee) + amount);
            self.total_paid.write(self.total_paid.read() + amount);
            self.emit(MockPayment { receipt_hash, payee, amount });
        }

        fn paid_to(self: @ContractState, payee: ContractAddress) -> u256 {
            self.paid.read(payee)
        }

        fn total_paid(self: @ContractState) -> u256 {
            self.total_paid.read()
        }
    }
}
