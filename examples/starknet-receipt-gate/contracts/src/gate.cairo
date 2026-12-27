use starknet::ContractAddress;

#[starknet::interface]
pub trait IReceiptGate<TContractState> {
    /// AA `__validate__`-style pre-check (view). Returns 'PASS' or a BLOCK reason code.
    fn validate_payment(
        self: @TContractState, receipt_hash: felt252, amount: u256, payee: ContractAddress,
    ) -> felt252;
    /// Only if validate_payment == 'PASS': consumes the receipt (mark_used), then pulls
    /// `amount` of the gate's ERC-20 from the caller (payer) to `payee` via transfer_from.
    /// The payer must have approved the gate for at least `amount`. Any refusal reverts the
    /// whole tx: no transfer, receipt not consumed.
    fn pay(ref self: TContractState, receipt_hash: felt252, amount: u256, payee: ContractAddress);
    /// Accounting mirror of successful transfers to a payee (source of truth: token balances).
    fn paid_to(self: @TContractState, payee: ContractAddress) -> u256;
    /// Accounting mirror: total moved by this gate.
    fn total_paid(self: @TContractState) -> u256;
    /// The ERC-20 this gate moves.
    fn token(self: @TContractState) -> ContractAddress;
}

#[starknet::contract]
pub mod ReceiptGate {
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{ContractAddress, get_block_timestamp, get_caller_address};
    use crate::registry::{IReceiptRegistryDispatcher, IReceiptRegistryDispatcherTrait};
    use crate::token::{IERC20Dispatcher, IERC20DispatcherTrait};

    #[storage]
    struct Storage {
        registry: ContractAddress,
        token: ContractAddress,
        paid: Map<ContractAddress, u256>,
        total_paid: u256,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        Payment: Payment,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Payment {
        #[key]
        pub receipt_hash: felt252,
        pub payer: ContractAddress,
        pub payee: ContractAddress,
        pub amount: u256,
    }

    #[constructor]
    fn constructor(ref self: ContractState, registry: ContractAddress, token: ContractAddress) {
        self.registry.write(registry);
        self.token.write(token);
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
            let payer = get_caller_address();
            // checks-effects-interactions: consume the receipt first ...
            IReceiptRegistryDispatcher { contract_address: self.registry.read() }
                .mark_used(receipt_hash);
            self.paid.write(payee, self.paid.read(payee) + amount);
            self.total_paid.write(self.total_paid.read() + amount);
            // ... then move real ERC-20 funds payer -> payee. A failing transfer_from
            // (no allowance / balance) reverts the whole tx, including mark_used.
            let ok = IERC20Dispatcher { contract_address: self.token.read() }
                .transfer_from(payer, payee, amount);
            assert(ok, 'TRANSFER_FAILED');
            self.emit(Payment { receipt_hash, payer, payee, amount });
        }

        fn paid_to(self: @ContractState, payee: ContractAddress) -> u256 {
            self.paid.read(payee)
        }

        fn total_paid(self: @ContractState) -> u256 {
            self.total_paid.read()
        }

        fn token(self: @ContractState) -> ContractAddress {
            self.token.read()
        }
    }
}
