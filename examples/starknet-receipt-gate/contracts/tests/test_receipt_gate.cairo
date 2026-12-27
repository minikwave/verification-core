use receipt_gate::{
    IReceiptGateDispatcher, IReceiptGateDispatcherTrait, IReceiptGateSafeDispatcher,
    IReceiptGateSafeDispatcherTrait, IReceiptRegistryDispatcher, IReceiptRegistryDispatcherTrait,
    IReceiptRegistrySafeDispatcher, IReceiptRegistrySafeDispatcherTrait, IERC20Dispatcher,
    IERC20DispatcherTrait,
};
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, declare, start_cheat_block_timestamp_global,
    start_cheat_caller_address, stop_cheat_caller_address,
};
use starknet::ContractAddress;

// Synthetic test data only.
const RECEIPT: felt252 = 0x5ec0de;
const AMOUNT: u256 = 1_000_000; // e.g. 1.000000 in a 6-decimal unit
const NOW: u64 = 1_800_000_000;
const EXPIRES: u64 = 1_800_000_600; // NOW + 10 min
const FUND: u256 = 5_000_000; // payer's starting mUSD balance

fn owner() -> ContractAddress {
    'owner'.try_into().unwrap()
}
fn payee() -> ContractAddress {
    'merchant'.try_into().unwrap()
}
fn attacker() -> ContractAddress {
    'attacker'.try_into().unwrap()
}
fn payer() -> ContractAddress {
    'payer'.try_into().unwrap()
}

#[derive(Copy, Drop)]
struct Env {
    reg: IReceiptRegistryDispatcher,
    gate: IReceiptGateDispatcher,
    token: IERC20Dispatcher,
}

/// Deploys token (FUND minted to payer), registry, gate; records RECEIPT; payer approves the
/// gate for `allowance`. All later gate calls are made as payer.
fn setup_with_allowance(allowance: u256) -> Env {
    let tok_class = declare("MockERC20").unwrap().contract_class();
    let mut ctor = array![payer().into()];
    FUND.serialize(ref ctor);
    let (tok_addr, _) = tok_class.deploy(@ctor).unwrap();
    let token = IERC20Dispatcher { contract_address: tok_addr };

    let reg_class = declare("ReceiptRegistry").unwrap().contract_class();
    let (reg_addr, _) = reg_class.deploy(@array![owner().into()]).unwrap();
    let gate_class = declare("ReceiptGate").unwrap().contract_class();
    let (gate_addr, _) = gate_class.deploy(@array![reg_addr.into(), tok_addr.into()]).unwrap();

    let reg = IReceiptRegistryDispatcher { contract_address: reg_addr };
    start_cheat_caller_address(reg_addr, owner());
    reg.set_gate(gate_addr);
    reg.record_receipt(RECEIPT, AMOUNT, payee(), EXPIRES);
    stop_cheat_caller_address(reg_addr);

    start_cheat_caller_address(tok_addr, payer());
    token.approve(gate_addr, allowance);
    stop_cheat_caller_address(tok_addr);

    start_cheat_caller_address(gate_addr, payer());
    start_cheat_block_timestamp_global(NOW);
    Env { reg, gate: IReceiptGateDispatcher { contract_address: gate_addr }, token }
}

fn setup() -> Env {
    setup_with_allowance(FUND)
}

/// Asserts no tokens moved and the receipt is still unconsumed.
fn assert_untouched(e: Env) {
    assert(e.token.balance_of(payer()) == FUND, 'payer balance changed');
    assert(e.token.balance_of(payee()) == 0, 'payee balance changed');
    assert(e.token.balance_of(attacker()) == 0, 'attacker balance changed');
    assert(e.gate.total_paid() == 0, 'ledger moved');
    assert(!e.reg.get_receipt(RECEIPT).used, 'receipt consumed');
}

fn safe_gate(g: IReceiptGateDispatcher) -> IReceiptGateSafeDispatcher {
    IReceiptGateSafeDispatcher { contract_address: g.contract_address }
}

// ---------- happy path ----------
#[test]
fn test_happy_path_pays_once() {
    let e = setup();
    let (reg, gate, token) = (e.reg, e.gate, e.token);
    assert(reg.is_valid(RECEIPT, NOW), 'should be valid');
    assert(gate.validate_payment(RECEIPT, AMOUNT, payee()) == 'PASS', 'should PASS');
    let payee_before = token.balance_of(payee());

    gate.pay(RECEIPT, AMOUNT, payee());

    // real ERC-20 movement
    assert(token.balance_of(payee()) == payee_before + AMOUNT, 'payee balance +amount');
    assert(token.balance_of(payer()) == FUND - AMOUNT, 'payer balance -amount');
    assert(token.allowance(payer(), gate.contract_address) == FUND - AMOUNT, 'allowance');
    assert(gate.paid_to(payee()) == AMOUNT, 'payee not credited');
    assert(gate.total_paid() == AMOUNT, 'total wrong');
    assert(reg.get_receipt(RECEIPT).used, 'not marked used');
    assert(!reg.is_valid(RECEIPT, NOW), 'still valid after use');
}

// ---------- negative 1: amount +1 minor unit ----------
#[test]
#[feature("safe_dispatcher")]
fn test_amount_plus_one_rejected_no_funds_moved() {
    let env = setup();
    let gate = env.gate;
    assert(gate.validate_payment(RECEIPT, AMOUNT + 1, payee()) == 'AMOUNT_MISMATCH', 'verdict');
    match safe_gate(gate).pay(RECEIPT, AMOUNT + 1, payee()) {
        Result::Ok(_) => panic!("pay should have reverted"),
        Result::Err(e) => assert(*e.at(0) == 'AMOUNT_MISMATCH', *e.at(0)),
    }
    assert(gate.paid_to(payee()) == 0, 'payee credited');
    assert_untouched(env);
}

// ---------- negative 2: expired ----------
#[test]
#[feature("safe_dispatcher")]
fn test_expired_rejected_no_funds_moved() {
    let env = setup();
    start_cheat_block_timestamp_global(EXPIRES); // now == expires_at -> expired
    assert(!env.reg.is_valid(RECEIPT, EXPIRES), 'should be invalid');
    match safe_gate(env.gate).pay(RECEIPT, AMOUNT, payee()) {
        Result::Ok(_) => panic!("pay should have reverted"),
        Result::Err(e) => assert(*e.at(0) == 'RECEIPT_EXPIRED', *e.at(0)),
    }
    assert_untouched(env);
}

// ---------- negative 3: reused receipt ----------
#[test]
#[feature("safe_dispatcher")]
fn test_reused_receipt_rejected_second_time() {
    let env = setup();
    let (gate, token) = (env.gate, env.token);
    gate.pay(RECEIPT, AMOUNT, payee());
    match safe_gate(gate).pay(RECEIPT, AMOUNT, payee()) {
        Result::Ok(_) => panic!("second pay should revert"),
        Result::Err(e) => assert(*e.at(0) == 'RECEIPT_USED', *e.at(0)),
    }
    // balances reflect exactly one transfer
    assert(token.balance_of(payee()) == AMOUNT, 'paid twice');
    assert(token.balance_of(payer()) == FUND - AMOUNT, 'payer debited twice');
    assert(gate.total_paid() == AMOUNT, 'ledger twice');
}

// ---------- re-registration ----------
#[test]
#[feature("safe_dispatcher")]
fn test_reregistration_rejected() {
    let reg = setup().reg;
    let safe = IReceiptRegistrySafeDispatcher { contract_address: reg.contract_address };
    start_cheat_caller_address(reg.contract_address, owner());
    // even with different terms, the same hash cannot be overwritten
    match safe.record_receipt(RECEIPT, AMOUNT * 10, attacker(), EXPIRES + 1000) {
        Result::Ok(_) => panic!("re-registration should revert"),
        Result::Err(e) => assert(*e.at(0) == 'ALREADY_REGISTERED', *e.at(0)),
    }
    let r = reg.get_receipt(RECEIPT);
    assert(r.amount == AMOUNT && r.payee == payee(), 'receipt overwritten');
}

// ---------- extra hardening ----------
#[test]
#[feature("safe_dispatcher")]
fn test_payee_mismatch_rejected() {
    let env = setup();
    match safe_gate(env.gate).pay(RECEIPT, AMOUNT, attacker()) {
        Result::Ok(_) => panic!("should revert"),
        Result::Err(e) => assert(*e.at(0) == 'PAYEE_MISMATCH', *e.at(0)),
    }
    assert_untouched(env);
}

#[test]
#[feature("safe_dispatcher")]
fn test_mark_used_only_by_gate() {
    let reg = setup().reg;
    let safe = IReceiptRegistrySafeDispatcher { contract_address: reg.contract_address };
    start_cheat_caller_address(reg.contract_address, attacker());
    match safe.mark_used(RECEIPT) {
        Result::Ok(_) => panic!("should revert"),
        Result::Err(e) => assert(*e.at(0) == 'NOT_GATE', *e.at(0)),
    }
}

#[test]
#[feature("safe_dispatcher")]
fn test_record_only_by_owner() {
    let reg = setup().reg;
    let safe = IReceiptRegistrySafeDispatcher { contract_address: reg.contract_address };
    start_cheat_caller_address(reg.contract_address, attacker());
    match safe.record_receipt(0xbad, AMOUNT, attacker(), EXPIRES) {
        Result::Ok(_) => panic!("should revert"),
        Result::Err(e) => assert(*e.at(0) == 'NOT_OWNER', *e.at(0)),
    }
}

#[test]
#[feature("safe_dispatcher")]
fn test_unknown_receipt_rejected() {
    let env = setup();
    match safe_gate(env.gate).pay(0x404, AMOUNT, payee()) {
        Result::Ok(_) => panic!("should revert"),
        Result::Err(e) => assert(*e.at(0) == 'UNKNOWN_RECEIPT', *e.at(0)),
    }
    assert_untouched(env);
}

// ---------- token-side refusals: valid receipt, but the ERC-20 pull fails ----------
// mark_used runs before transfer_from, so these prove the revert is atomic:
// the receipt must NOT stay consumed when the transfer fails.
#[test]
#[feature("safe_dispatcher")]
fn test_no_allowance_reverts_receipt_not_consumed() {
    let env = setup_with_allowance(0);
    assert(env.gate.validate_payment(RECEIPT, AMOUNT, payee()) == 'PASS', 'receipt itself valid');
    match safe_gate(env.gate).pay(RECEIPT, AMOUNT, payee()) {
        Result::Ok(_) => panic!("should revert"),
        Result::Err(e) => assert(*e.at(0) == 'INSUFFICIENT_ALLOWANCE', *e.at(0)),
    }
    assert_untouched(env);
    assert(env.reg.is_valid(RECEIPT, NOW), 'receipt should stay valid');
}

#[test]
#[feature("safe_dispatcher")]
fn test_allowance_one_short_reverts() {
    let env = setup_with_allowance(AMOUNT - 1);
    match safe_gate(env.gate).pay(RECEIPT, AMOUNT, payee()) {
        Result::Ok(_) => panic!("should revert"),
        Result::Err(e) => assert(*e.at(0) == 'INSUFFICIENT_ALLOWANCE', *e.at(0)),
    }
    assert_untouched(env);
}

#[test]
#[feature("safe_dispatcher")]
fn test_insufficient_balance_reverts_receipt_not_consumed() {
    let env = setup();
    // payer drains its balance elsewhere after approving the gate
    start_cheat_caller_address(env.token.contract_address, payer());
    env.token.transfer(attacker(), FUND);
    stop_cheat_caller_address(env.token.contract_address);
    match safe_gate(env.gate).pay(RECEIPT, AMOUNT, payee()) {
        Result::Ok(_) => panic!("should revert"),
        Result::Err(e) => assert(*e.at(0) == 'INSUFFICIENT_BALANCE', *e.at(0)),
    }
    assert(env.token.balance_of(payee()) == 0, 'payee balance changed');
    assert(env.token.balance_of(attacker()) == FUND, 'drain');
    assert(env.gate.total_paid() == 0, 'ledger moved');
    assert(!env.reg.get_receipt(RECEIPT).used, 'receipt consumed');
}
