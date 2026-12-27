//! Solana Receipt Gate (PoC, native `solana-program`, no Anchor).
//!
//! An SPL token transfer executes only if a recorded receipt exists for it:
//! exact amount, exact payee, not expired (Clock), never used before.
//! The receipt is marked used *before* the CPI transfer; if the transfer
//! fails the whole transaction reverts, so the receipt is not left consumed.
//! Any mismatch returns a custom error and moves 0 tokens.
//!
//! Instructions (first byte = tag):
//!   0 InitConfig                       accounts: [authority (signer, writable), config PDA (writable), system program]
//!   1 RecordReceipt { hash, amount, payee, expires_at }
//!                                      accounts: [authority (signer, writable), config PDA, receipt PDA (writable), system program]
//!   2 Pay { hash, amount, payee }      accounts: [payer (signer), receipt PDA (writable), payer token acct (writable),
//!                                                 payee token acct (writable), SPL Token program]
//!
//! PDAs: config = ["config"], receipt = ["receipt", hash(32 bytes)].
//! Status: proof of concept, local validator / LiteSVM only, not audited.

use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey,
    pubkey::Pubkey,
    rent::Rent,
    system_instruction, system_program,
    sysvar::Sysvar,
};

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process_instruction);

/// Classic SPL Token program id (Tokenkeg...).
pub const SPL_TOKEN_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

pub const CONFIG_SEED: &[u8] = b"config";
pub const RECEIPT_SEED: &[u8] = b"receipt";
pub const CONFIG_LEN: usize = 1 + 32 + 1; // tag, authority, bump
pub const RECEIPT_LEN: usize = 1 + 8 + 32 + 8 + 1 + 1; // tag, amount, payee, expires_at, used, bump
const CONFIG_TAG: u8 = 0xC0;
const RECEIPT_TAG: u8 = 0xEC;

/// Custom error codes (surfaced as `custom program error: 0x..`).
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GateError {
    InvalidInstruction = 1,
    UnknownReceipt = 2,
    ReceiptUsed = 3,
    ReceiptExpired = 4,
    AmountMismatch = 5,
    PayeeMismatch = 6,
    NotAuthority = 7,
    AlreadyRegistered = 8,
    AlreadyInitialized = 9,
    BadTokenProgram = 10,
    BadAccount = 11,
}

impl GateError {
    pub fn name(code: u32) -> &'static str {
        match code {
            1 => "INVALID_INSTRUCTION",
            2 => "UNKNOWN_RECEIPT",
            3 => "RECEIPT_USED",
            4 => "RECEIPT_EXPIRED",
            5 => "AMOUNT_MISMATCH",
            6 => "PAYEE_MISMATCH",
            7 => "NOT_AUTHORITY",
            8 => "ALREADY_REGISTERED",
            9 => "ALREADY_INITIALIZED",
            10 => "BAD_TOKEN_PROGRAM",
            11 => "BAD_ACCOUNT",
            _ => "UNKNOWN_ERROR",
        }
    }
}

impl From<GateError> for ProgramError {
    fn from(e: GateError) -> Self {
        ProgramError::Custom(e as u32)
    }
}

pub fn config_pda(program_id: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[CONFIG_SEED], program_id)
}

pub fn receipt_pda(program_id: &Pubkey, hash: &[u8; 32]) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[RECEIPT_SEED, hash], program_id)
}

/// Decoded receipt account.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Receipt {
    pub amount: u64,
    pub payee: Pubkey,
    pub expires_at: i64,
    pub used: bool,
    pub bump: u8,
}

impl Receipt {
    pub fn unpack(d: &[u8]) -> Option<Self> {
        if d.len() != RECEIPT_LEN || d[0] != RECEIPT_TAG {
            return None;
        }
        Some(Receipt {
            amount: u64::from_le_bytes(d[1..9].try_into().ok()?),
            payee: Pubkey::new_from_array(d[9..41].try_into().ok()?),
            expires_at: i64::from_le_bytes(d[41..49].try_into().ok()?),
            used: d[49] != 0,
            bump: d[50],
        })
    }
    fn pack(&self, d: &mut [u8]) {
        d[0] = RECEIPT_TAG;
        d[1..9].copy_from_slice(&self.amount.to_le_bytes());
        d[9..41].copy_from_slice(self.payee.as_ref());
        d[41..49].copy_from_slice(&self.expires_at.to_le_bytes());
        d[49] = self.used as u8;
        d[50] = self.bump;
    }
}

// ---------- instruction builders (used by tests and documented for clients) ----------

pub fn ix_init_config(program_id: &Pubkey, authority: &Pubkey) -> Instruction {
    Instruction {
        program_id: *program_id,
        accounts: vec![
            AccountMeta::new(*authority, true),
            AccountMeta::new(config_pda(program_id).0, false),
            AccountMeta::new_readonly(system_program::ID, false),
        ],
        data: vec![0],
    }
}

pub fn ix_record_receipt(
    program_id: &Pubkey,
    authority: &Pubkey,
    hash: [u8; 32],
    amount: u64,
    payee: &Pubkey,
    expires_at: i64,
) -> Instruction {
    let mut data = vec![1u8];
    data.extend_from_slice(&hash);
    data.extend_from_slice(&amount.to_le_bytes());
    data.extend_from_slice(payee.as_ref());
    data.extend_from_slice(&expires_at.to_le_bytes());
    Instruction {
        program_id: *program_id,
        accounts: vec![
            AccountMeta::new(*authority, true),
            AccountMeta::new_readonly(config_pda(program_id).0, false),
            AccountMeta::new(receipt_pda(program_id, &hash).0, false),
            AccountMeta::new_readonly(system_program::ID, false),
        ],
        data,
    }
}

pub fn ix_pay(
    program_id: &Pubkey,
    payer: &Pubkey,
    hash: [u8; 32],
    amount: u64,
    payee: &Pubkey,
    payer_token: &Pubkey,
    payee_token: &Pubkey,
) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(&hash);
    data.extend_from_slice(&amount.to_le_bytes());
    data.extend_from_slice(payee.as_ref());
    Instruction {
        program_id: *program_id,
        accounts: vec![
            AccountMeta::new_readonly(*payer, true),
            AccountMeta::new(receipt_pda(program_id, &hash).0, false),
            AccountMeta::new(*payer_token, false),
            AccountMeta::new(*payee_token, false),
            AccountMeta::new_readonly(SPL_TOKEN_ID, false),
        ],
        data,
    }
}

// ---------- processor ----------

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (&tag, rest) = data.split_first().ok_or(GateError::InvalidInstruction)?;
    match tag {
        0 => init_config(program_id, accounts),
        1 => {
            if rest.len() != 32 + 8 + 32 + 8 {
                return Err(GateError::InvalidInstruction.into());
            }
            let hash: [u8; 32] = rest[0..32].try_into().unwrap();
            let amount = u64::from_le_bytes(rest[32..40].try_into().unwrap());
            let payee = Pubkey::new_from_array(rest[40..72].try_into().unwrap());
            let expires_at = i64::from_le_bytes(rest[72..80].try_into().unwrap());
            record_receipt(program_id, accounts, hash, amount, payee, expires_at)
        }
        2 => {
            if rest.len() != 32 + 8 + 32 {
                return Err(GateError::InvalidInstruction.into());
            }
            let hash: [u8; 32] = rest[0..32].try_into().unwrap();
            let amount = u64::from_le_bytes(rest[32..40].try_into().unwrap());
            let payee = Pubkey::new_from_array(rest[40..72].try_into().unwrap());
            pay(program_id, accounts, hash, amount, payee)
        }
        _ => Err(GateError::InvalidInstruction.into()),
    }
}

fn create_pda<'a>(
    program_id: &Pubkey,
    funder: &AccountInfo<'a>,
    pda: &AccountInfo<'a>,
    system: &AccountInfo<'a>,
    len: usize,
    seeds: &[&[u8]],
) -> ProgramResult {
    let lamports = Rent::get()?.minimum_balance(len);
    invoke_signed(
        &system_instruction::create_account(funder.key, pda.key, lamports, len as u64, program_id),
        &[funder.clone(), pda.clone(), system.clone()],
        &[seeds],
    )
}

fn init_config(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
    let it = &mut accounts.iter();
    let authority = next_account_info(it)?;
    let config = next_account_info(it)?;
    let system = next_account_info(it)?;
    if !authority.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let (expected, bump) = config_pda(program_id);
    if *config.key != expected || *system.key != system_program::ID {
        return Err(GateError::BadAccount.into());
    }
    if config.owner == program_id || config.data_len() > 0 {
        return Err(GateError::AlreadyInitialized.into());
    }
    create_pda(program_id, authority, config, system, CONFIG_LEN, &[CONFIG_SEED, &[bump]])?;
    let mut d = config.try_borrow_mut_data()?;
    d[0] = CONFIG_TAG;
    d[1..33].copy_from_slice(authority.key.as_ref());
    d[33] = bump;
    Ok(())
}

fn record_receipt(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    hash: [u8; 32],
    amount: u64,
    payee: Pubkey,
    expires_at: i64,
) -> ProgramResult {
    let it = &mut accounts.iter();
    let authority = next_account_info(it)?;
    let config = next_account_info(it)?;
    let receipt = next_account_info(it)?;
    let system = next_account_info(it)?;
    if !authority.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if *config.key != config_pda(program_id).0 || config.owner != program_id {
        return Err(GateError::BadAccount.into());
    }
    {
        let c = config.try_borrow_data()?;
        if c.len() != CONFIG_LEN || c[0] != CONFIG_TAG {
            return Err(GateError::BadAccount.into());
        }
        if c[1..33] != authority.key.to_bytes() {
            return Err(GateError::NotAuthority.into());
        }
    }
    let (expected, bump) = receipt_pda(program_id, &hash);
    if *receipt.key != expected || *system.key != system_program::ID {
        return Err(GateError::BadAccount.into());
    }
    if receipt.owner == program_id || receipt.data_len() > 0 {
        return Err(GateError::AlreadyRegistered.into());
    }
    create_pda(program_id, authority, receipt, system, RECEIPT_LEN, &[RECEIPT_SEED, &hash, &[bump]])?;
    let r = Receipt { amount, payee, expires_at, used: false, bump };
    r.pack(&mut receipt.try_borrow_mut_data()?);
    Ok(())
}

fn pay(program_id: &Pubkey, accounts: &[AccountInfo], hash: [u8; 32], amount: u64, payee: Pubkey) -> ProgramResult {
    let it = &mut accounts.iter();
    let payer = next_account_info(it)?;
    let receipt_ai = next_account_info(it)?;
    let payer_token = next_account_info(it)?;
    let payee_token = next_account_info(it)?;
    let token_program = next_account_info(it)?;
    if !payer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if *token_program.key != SPL_TOKEN_ID {
        return Err(GateError::BadTokenProgram.into());
    }
    // 1. receipt must exist at the PDA for this hash and be owned by this program
    if *receipt_ai.key != receipt_pda(program_id, &hash).0 || receipt_ai.owner != program_id {
        return Err(GateError::UnknownReceipt.into());
    }
    let mut r = Receipt::unpack(&receipt_ai.try_borrow_data()?).ok_or(GateError::UnknownReceipt)?;
    // 2. single use
    if r.used {
        return Err(GateError::ReceiptUsed.into());
    }
    // 3. freshness against the on-chain clock (expired when now >= expires_at)
    if Clock::get()?.unix_timestamp >= r.expires_at {
        return Err(GateError::ReceiptExpired.into());
    }
    // 4. exact amount
    if amount != r.amount {
        return Err(GateError::AmountMismatch.into());
    }
    // 5. exact payee: the instruction's payee AND the destination token account's owner
    if payee != r.payee {
        return Err(GateError::PayeeMismatch.into());
    }
    {
        let d = payee_token.try_borrow_data()?;
        if payee_token.owner != &SPL_TOKEN_ID || d.len() < 64 || d[32..64] != r.payee.to_bytes() {
            return Err(GateError::PayeeMismatch.into());
        }
    }
    // consume the receipt BEFORE funds move
    r.used = true;
    r.pack(&mut receipt_ai.try_borrow_mut_data()?);
    // SPL Token `Transfer` (tag 3, amount u64 LE): source, destination, owner(signer)
    let mut data = vec![3u8];
    data.extend_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: SPL_TOKEN_ID,
        accounts: vec![
            AccountMeta::new(*payer_token.key, false),
            AccountMeta::new(*payee_token.key, false),
            AccountMeta::new_readonly(*payer.key, true),
        ],
        data,
    };
    invoke(&ix, &[payer_token.clone(), payee_token.clone(), payer.clone(), token_program.clone()])
}
