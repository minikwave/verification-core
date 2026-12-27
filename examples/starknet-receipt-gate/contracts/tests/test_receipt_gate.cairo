use receipt_gate::{
    IReceiptGateDispatcher, IReceiptGateDispatcherTrait, IReceiptGateSafeDispatcher,
    IReceiptGateSafeDispatcherTrait, IReceiptRegistryDispatcher, IReceiptRegistryDispatcherTrait,
    IReceiptRegistrySafeDispatcher, IReceiptRegistrySafeDispatcherTrait,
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

fn owner() -> ContractAddress {
    'owner'.try_into().unwrap()
}
fn payee() -> ContractAddress {
    'merchant'.try_into().unwrap()
}
fn attacker() -> ContractAddress {
    'attacker'.try_into().unwrap()
}

fn setup() -> (IReceiptRegistryDispatcher, IReceiptGateDispatcher) {
    let reg_class = declare("ReceiptRegistry").unwrap().contract_class();
    let (reg_addr, _) = reg_class.deploy(@array![owner().into()]).unwrap();
    let gate_class = declare("ReceiptGate").unwrap().contract_class();
    let (gate_addr, _) = gate_class.deploy(@array![reg_addr.into()]).unwrap();

    let reg = IReceiptRegistryDispatcher { contract_address: reg_addr };
    start_cheat_caller_address(reg_addr, owner());
    reg.set_gate(gate_addr);
    reg.record_receipt(RECEIPT, AMOUNT, payee(), EXPIRES);
    stop_cheat_caller_address(reg_addr);

    start_cheat_block_timestamp_global(NOW);
    (reg, IReceiptGateDispatcher { contract_address: gate_addr })
}

fn safe_gate(g: IReceiptGateDispatcher) -> IReceiptGateSafeDispatcher {
    IReceiptGateSafeDispatcher { contract_address: g.contract_address }
}

// ---------- happy path ----------
#[test]
fn test_happy_path_pays_once() {
    let (reg, gate) = setup();
    assert(reg.is_valid(RECEIPT, NOW), 'should be valid');
    assert(gate.validate_payment(RECEIPT, AMOUNT, payee()) == 'PASS', 'should PASS');

    gate.pay(RECEIPT, AMOUNT, payee());

    assert(gate.paid_to(payee()) == AMOUNT, 'payee not credited');
    assert(gate.total_paid() == AMOUNT, 'total wrong');
    assert(reg.get_receipt(RECEIPT).used, 'not marked used');
    assert(!reg.is_valid(RECEIPT, NOW), 'still valid after use');
}

// ---------- negative 1: amount +1 minor unit ----------
#[test]
#[feature("safe_dispatcher")]
fn test_amount_plus_one_rejected_no_funds_moved() {
    let (reg, gate) = setup();
    assert(gate.validate_payment(RECEIPT, AMOUNT + 1, payee()) == 'AMOUNT_MISMATCH', 'verdict');
    match safe_gate(gate).pay(RECEIPT, AMOUNT + 1, payee()) {
        Result::Ok(_) => panic!("pay should have reverted"),
        Result::Err(e) => assert(*e.at(0) == 'AMOUNT_MISMATCH', *e.at(0)),
    }
    assert(gate.total_paid() == 0, 'funds moved');
    assert(gate.paid_to(payee()) == 0, 'payee credited');
    assert(!reg.get_receipt(RECEIPT).used, 'receipt consumed');
}

// ---------- negative 2: expired ----------
#[test]
#[feature("safe_dispatcher")]
fn test_expired_rejected_no_funds_moved() {
    let (reg, gate) = setup();
    start_cheat_block_timestamp_global(EXPIRES); // now == expires_at -> expired
    assert(!reg.is_valid(RECEIPT, EXPIRES), 'should be invalid');
    match safe_gate(gate).pay(RECEIPT, AMOUNT, payee()) {
        Result::Ok(_) => panic!("pay should have reverted"),
        Result::Err(e) => assert(*e.at(0) == 'RECEIPT_EXPIRED', *e.at(0)),
    }
    assert(gate.total_paid() == 0, 'funds moved');
}

// ---------- negative 3: reused receipt ----------
#[test]
#[feature("safe_dispatcher")]
fn test_reused_receipt_rejected_second_time() {
    let (_reg, gate) = setup();
    gate.pay(RECEIPT, AMOUNT, payee());
    match safe_gate(gate).pay(RECEIPT, AMOUNT, payee()) {
        Result::Ok(_) => panic!("second pay should revert"),
        Result::Err(e) => assert(*e.at(0) == 'RECEIPT_USED', *e.at(0)),
    }
    assert(gate.total_paid() == AMOUNT, 'paid twice'); // only the first one moved
}

// ---------- re-registration ----------
#[test]
#[feature("safe_dispatcher")]
fn test_reregistration_rejected() {
    let (reg, _gate) = setup();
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
    let (_reg, gate) = setup();
    match safe_gate(gate).pay(RECEIPT, AMOUNT, attacker()) {
        Result::Ok(_) => panic!("should revert"),
        Result::Err(e) => assert(*e.at(0) == 'PAYEE_MISMATCH', *e.at(0)),
    }
    assert(gate.total_paid() == 0, 'funds moved');
}

#[test]
#[feature("safe_dispatcher")]
fn test_mark_used_only_by_gate() {
    let (reg, _gate) = setup();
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
    let (reg, _gate) = setup();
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
    let (_reg, gate) = setup();
    match safe_gate(gate).pay(0x404, AMOUNT, payee()) {
        Result::Ok(_) => panic!("should revert"),
        Result::Err(e) => assert(*e.at(0) == 'UNKNOWN_RECEIPT', *e.at(0)),
    }
    assert(gate.total_paid() == 0, 'funds moved');
}
