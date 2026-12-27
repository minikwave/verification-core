//! LiteSVM tests: load the compiled SBF program (`cargo build-sbf` first) plus the
//! real SPL Token program bundled with LiteSVM, then check balances move exactly
//! once and only for a valid receipt.

use litesvm::LiteSVM;
use solana_receipt_gate::{
    ix_init_config, ix_pay, ix_record_receipt, receipt_pda, GateError, Receipt, SPL_TOKEN_ID,
};
use solana_sdk::{
    clock::Clock,
    instruction::{Instruction, InstructionError},
    program_pack::Pack,
    pubkey::Pubkey,
    signature::{Keypair, Signer},
    system_instruction,
    transaction::{Transaction, TransactionError},
};

const AMOUNT: u64 = 1_000_000; // 1.000000 test token (6 decimals)
const NOW: i64 = 1_800_000_000;

struct Env {
    svm: LiteSVM,
    program_id: Pubkey,
    authority: Keypair,
    payer: Keypair,
    merchant: Keypair,
    payer_ata: Pubkey,
    merchant_ata: Pubkey,
}

fn so_path() -> String {
    format!("{}/target/deploy/solana_receipt_gate.so", env!("CARGO_MANIFEST_DIR"))
}

fn send(svm: &mut LiteSVM, ixs: &[Instruction], signers: &[&Keypair]) -> Result<(), TransactionError> {
    svm.expire_blockhash();
    let tx = Transaction::new_signed_with_payer(ixs, Some(&signers[0].pubkey()), signers, svm.latest_blockhash());
    svm.send_transaction(tx).map(|_| ()).map_err(|e| e.err)
}

fn token_balance(svm: &LiteSVM, acct: &Pubkey) -> u64 {
    let a = svm.get_account(acct).expect("token account");
    spl_token::state::Account::unpack(&a.data).unwrap().amount
}

fn new_token_account(svm: &mut LiteSVM, fee: &Keypair, mint: &Pubkey, owner: &Pubkey) -> Pubkey {
    let acct = Keypair::new();
    let rent = svm.minimum_balance_for_rent_exemption(spl_token::state::Account::LEN);
    send(
        svm,
        &[
            system_instruction::create_account(&fee.pubkey(), &acct.pubkey(), rent, spl_token::state::Account::LEN as u64, &SPL_TOKEN_ID),
            spl_token::instruction::initialize_account3(&SPL_TOKEN_ID, &acct.pubkey(), mint, owner).unwrap(),
        ],
        &[fee, &acct],
    )
    .unwrap();
    acct.pubkey()
}

fn set_now(svm: &mut LiteSVM, t: i64) {
    let mut c: Clock = svm.get_sysvar();
    c.unix_timestamp = t;
    svm.set_sysvar(&c);
}

fn setup() -> Env {
    let mut svm = LiteSVM::new();
    let program_id = Pubkey::new_unique();
    svm.add_program_from_file(program_id, so_path()).expect("build the program first: cargo build-sbf");
    set_now(&mut svm, NOW);
    let authority = Keypair::new();
    let payer = Keypair::new();
    let merchant = Keypair::new();
    for k in [&authority, &payer, &merchant] {
        svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
    }
    // synthetic test mint (6 decimals), authority mints 5.000000 to payer
    let mint = Keypair::new();
    let rent = svm.minimum_balance_for_rent_exemption(spl_token::state::Mint::LEN);
    send(
        &mut svm,
        &[
            system_instruction::create_account(&authority.pubkey(), &mint.pubkey(), rent, spl_token::state::Mint::LEN as u64, &SPL_TOKEN_ID),
            spl_token::instruction::initialize_mint2(&SPL_TOKEN_ID, &mint.pubkey(), &authority.pubkey(), None, 6).unwrap(),
        ],
        &[&authority, &mint],
    )
    .unwrap();
    let payer_ata = new_token_account(&mut svm, &authority, &mint.pubkey(), &payer.pubkey());
    let merchant_ata = new_token_account(&mut svm, &authority, &mint.pubkey(), &merchant.pubkey());
    send(
        &mut svm,
        &[spl_token::instruction::mint_to(&SPL_TOKEN_ID, &mint.pubkey(), &payer_ata, &authority.pubkey(), &[], 5 * AMOUNT).unwrap()],
        &[&authority],
    )
    .unwrap();
    send(&mut svm, &[ix_init_config(&program_id, &authority.pubkey())], &[&authority]).unwrap();
    Env { svm, program_id, authority, payer, merchant, payer_ata, merchant_ata }
}

fn record(e: &mut Env, hash: [u8; 32], amount: u64, payee: &Pubkey, expires_at: i64) -> Result<(), TransactionError> {
    let ix = ix_record_receipt(&e.program_id, &e.authority.pubkey(), hash, amount, payee, expires_at);
    let a = e.authority.insecure_clone();
    send(&mut e.svm, &[ix], &[&a])
}

fn pay(e: &mut Env, hash: [u8; 32], amount: u64, payee: &Pubkey, dest: &Pubkey) -> Result<(), TransactionError> {
    let ix = ix_pay(&e.program_id, &e.payer.pubkey(), hash, amount, payee, &e.payer_ata, dest);
    let p = e.payer.insecure_clone();
    send(&mut e.svm, &[ix], &[&p])
}

fn custom(err: Result<(), TransactionError>) -> GateError {
    match err {
        Err(TransactionError::InstructionError(_, InstructionError::Custom(c))) => match c {
            2 => GateError::UnknownReceipt,
            3 => GateError::ReceiptUsed,
            4 => GateError::ReceiptExpired,
            5 => GateError::AmountMismatch,
            6 => GateError::PayeeMismatch,
            7 => GateError::NotAuthority,
            8 => GateError::AlreadyRegistered,
            other => panic!("unexpected custom code {other}"),
        },
        other => panic!("expected custom program error, got {other:?}"),
    }
}

fn h(n: u8) -> [u8; 32] {
    [n; 32]
}

fn balances(e: &Env) -> (u64, u64) {
    (token_balance(&e.svm, &e.payer_ata), token_balance(&e.svm, &e.merchant_ata))
}

fn receipt(e: &Env, hash: [u8; 32]) -> Receipt {
    let a = e.svm.get_account(&receipt_pda(&e.program_id, &hash).0).unwrap();
    Receipt::unpack(&a.data).unwrap()
}

#[test]
fn happy_path_moves_exact_amount_and_consumes_receipt() {
    let mut e = setup();
    let m = e.merchant.pubkey();
    record(&mut e, h(1), AMOUNT, &m, NOW + 3600).unwrap();
    assert_eq!(balances(&e), (5 * AMOUNT, 0));
    let dest = e.merchant_ata;
    pay(&mut e, h(1), AMOUNT, &m, &dest).unwrap();
    assert_eq!(balances(&e), (4 * AMOUNT, AMOUNT));
    assert!(receipt(&e, h(1)).used);
}

#[test]
fn amount_plus_one_is_refused_and_moves_nothing() {
    let mut e = setup();
    let m = e.merchant.pubkey();
    record(&mut e, h(2), AMOUNT, &m, NOW + 3600).unwrap();
    let dest = e.merchant_ata;
    assert_eq!(custom(pay(&mut e, h(2), AMOUNT + 1, &m, &dest)), GateError::AmountMismatch);
    assert_eq!(balances(&e), (5 * AMOUNT, 0));
    assert!(!receipt(&e, h(2)).used);
}

#[test]
fn expired_receipt_is_refused() {
    let mut e = setup();
    let m = e.merchant.pubkey();
    record(&mut e, h(3), AMOUNT, &m, NOW + 60).unwrap();
    set_now(&mut e.svm, NOW + 60); // now >= expires_at
    let dest = e.merchant_ata;
    assert_eq!(custom(pay(&mut e, h(3), AMOUNT, &m, &dest)), GateError::ReceiptExpired);
    assert_eq!(balances(&e), (5 * AMOUNT, 0));
    assert!(!receipt(&e, h(3)).used);
}

#[test]
fn reused_receipt_is_refused_after_first_pay() {
    let mut e = setup();
    let m = e.merchant.pubkey();
    record(&mut e, h(4), AMOUNT, &m, NOW + 3600).unwrap();
    let dest = e.merchant_ata;
    pay(&mut e, h(4), AMOUNT, &m, &dest).unwrap();
    assert_eq!(custom(pay(&mut e, h(4), AMOUNT, &m, &dest)), GateError::ReceiptUsed);
    assert_eq!(balances(&e), (4 * AMOUNT, AMOUNT));
}

#[test]
fn payee_mismatch_is_refused_both_in_args_and_destination_account() {
    let mut e = setup();
    let m = e.merchant.pubkey();
    record(&mut e, h(5), AMOUNT, &m, NOW + 3600).unwrap();
    // (a) attacker names a different payee in the instruction
    let attacker = Keypair::new();
    let mint = spl_token::state::Account::unpack(&e.svm.get_account(&e.payer_ata).unwrap().data).unwrap().mint;
    let fee = e.authority.insecure_clone();
    let attacker_ata = new_token_account(&mut e.svm, &fee, &mint, &attacker.pubkey());
    assert_eq!(custom(pay(&mut e, h(5), AMOUNT, &attacker.pubkey(), &attacker_ata)), GateError::PayeeMismatch);
    // (b) correct payee in args but destination token account owned by someone else
    assert_eq!(custom(pay(&mut e, h(5), AMOUNT, &m, &attacker_ata)), GateError::PayeeMismatch);
    assert_eq!(balances(&e), (5 * AMOUNT, 0));
    assert_eq!(token_balance(&e.svm, &attacker_ata), 0);
    assert!(!receipt(&e, h(5)).used);
}

#[test]
fn unknown_receipt_is_refused() {
    let mut e = setup();
    let m = e.merchant.pubkey();
    let dest = e.merchant_ata;
    assert_eq!(custom(pay(&mut e, h(6), AMOUNT, &m, &dest)), GateError::UnknownReceipt);
    assert_eq!(balances(&e), (5 * AMOUNT, 0));
}

#[test]
fn non_authority_cannot_record() {
    let mut e = setup();
    let m = e.merchant.pubkey();
    let mallory = Keypair::new();
    e.svm.airdrop(&mallory.pubkey(), 1_000_000_000).unwrap();
    let ix = ix_record_receipt(&e.program_id, &mallory.pubkey(), h(7), AMOUNT, &m, NOW + 3600);
    assert_eq!(custom(send(&mut e.svm, &[ix], &[&mallory])), GateError::NotAuthority);
    assert!(e.svm.get_account(&receipt_pda(&e.program_id, &h(7)).0).map_or(true, |a| a.data.is_empty()));
}

#[test]
fn re_registering_same_hash_is_refused() {
    let mut e = setup();
    let m = e.merchant.pubkey();
    record(&mut e, h(8), AMOUNT, &m, NOW + 3600).unwrap();
    assert_eq!(custom(record(&mut e, h(8), AMOUNT * 9, &m, NOW + 99_999)), GateError::AlreadyRegistered);
    assert_eq!(receipt(&e, h(8)).amount, AMOUNT);
}

#[test]
fn failed_transfer_does_not_leave_receipt_consumed() {
    // receipt for more than the payer holds: checks pass, SPL transfer fails,
    // whole tx reverts so the receipt stays unused and nothing moves.
    let mut e = setup();
    let m = e.merchant.pubkey();
    record(&mut e, h(9), 6 * AMOUNT, &m, NOW + 3600).unwrap();
    let dest = e.merchant_ata;
    assert!(pay(&mut e, h(9), 6 * AMOUNT, &m, &dest).is_err());
    assert_eq!(balances(&e), (5 * AMOUNT, 0));
    assert!(!receipt(&e, h(9)).used);
}
