/// Aptos Receipt Gate (PoC, local testnet / unit tests only).
///
/// A payment executes only if a verified receipt exists for it: exact amount,
/// exact payee, not expired, never used before, and signed (ed25519) by the
/// registry's authority key. On PASS the gate marks the receipt used and then
/// moves a synthetic test fungible asset (mUSD, 6 decimals) payer -> payee.
/// Any failure aborts with a distinct error code, and an abort reverts the
/// whole transaction, so nothing moves and the receipt is not consumed.
///
/// Two parts, mirroring the Starknet example:
///   * Registry  - `record_receipt` (authority only), stored in a Table.
///   * Gate      - `validate_payment` (view verdict) and `execute_gated`.
///   * MockUSD   - test-only managed FA with an admin mint; not a real token.
module receipt_gate::receipt_gate {
    use std::option;
    use std::signer;
    use std::string;
    use std::vector;
    use aptos_std::bcs;
    use aptos_std::ed25519;
    use aptos_std::table::{Self, Table};
    use aptos_framework::fungible_asset::{Self, MintRef, Metadata};
    use aptos_framework::object::{Self, Object};
    use aptos_framework::primary_fungible_store;
    use aptos_framework::timestamp;

    // ---- error codes (distinct; 0 is PASS in validate_payment) ----
    const E_NOT_ADMIN: u64 = 1;
    const E_ALREADY_REGISTERED: u64 = 2;
    const E_UNKNOWN_RECEIPT: u64 = 3;
    const E_RECEIPT_USED: u64 = 4;
    const E_RECEIPT_EXPIRED: u64 = 5;
    const E_AMOUNT_MISMATCH: u64 = 6;
    const E_PAYEE_MISMATCH: u64 = 7;
    const E_BAD_SIGNATURE: u64 = 8;
    const E_NOT_INITIALIZED: u64 = 9;
    const E_ALREADY_INITIALIZED: u64 = 10;
    const E_BAD_HASH: u64 = 11;
    const E_BAD_PUBKEY: u64 = 12;

    const PASS: u64 = 0;
    /// Domain separator prepended to every signed receipt message.
    const DOMAIN: vector<u8> = b"APTOS_RECEIPT_GATE_V1";
    const TOKEN_SEED: vector<u8> = b"receipt_gate_mUSD";

    struct Receipt has store, drop, copy {
        amount: u64,
        payee: address,
        expires_at: u64,
        used: bool,
    }

    /// Lives at @receipt_gate (the publisher).
    struct Registry has key {
        admin: address,
        /// 32-byte ed25519 public key of the receipt authority.
        authority_pubkey: vector<u8>,
        receipts: Table<vector<u8>, Receipt>,
        total_paid: u64,
    }

    /// Test token capability (MockUSD). Lives at @receipt_gate.
    struct MockUSD has key {
        metadata: Object<Metadata>,
        mint_ref: MintRef,
    }

    // ---------------- setup ----------------

    /// Publisher initialises the registry with the authority's ed25519 public key
    /// and creates the synthetic mUSD test asset.
    public entry fun init(admin: &signer, authority_pubkey: vector<u8>) {
        let addr = signer::address_of(admin);
        assert!(addr == @receipt_gate, E_NOT_ADMIN);
        assert!(!exists<Registry>(addr), E_ALREADY_INITIALIZED);
        assert!(vector::length(&authority_pubkey) == 32, E_BAD_PUBKEY);
        move_to(admin, Registry {
            admin: addr,
            authority_pubkey,
            receipts: table::new(),
            total_paid: 0,
        });
        let cref = object::create_named_object(admin, TOKEN_SEED);
        primary_fungible_store::create_primary_store_enabled_fungible_asset(
            &cref,
            option::none(),
            string::utf8(b"Mock USD (test only)"),
            string::utf8(b"mUSD"),
            6,
            string::utf8(b""),
            string::utf8(b""),
        );
        move_to(admin, MockUSD {
            metadata: object::object_from_constructor_ref<Metadata>(&cref),
            mint_ref: fungible_asset::generate_mint_ref(&cref),
        });
    }

    /// Admin-only mint of the synthetic test asset (demo funding).
    public entry fun mint_test(admin: &signer, to: address, amount: u64) acquires MockUSD {
        assert!(signer::address_of(admin) == @receipt_gate, E_NOT_ADMIN);
        assert!(exists<MockUSD>(@receipt_gate), E_NOT_INITIALIZED);
        let m = borrow_global<MockUSD>(@receipt_gate);
        primary_fungible_store::mint(&m.mint_ref, to, amount);
    }

    // ---------------- registry ----------------

    /// Authority (registry admin) records a receipt. Re-registering a hash aborts.
    public entry fun record_receipt(
        authority: &signer,
        hash: vector<u8>,
        amount: u64,
        payee: address,
        expires_at: u64,
    ) acquires Registry {
        assert!(exists<Registry>(@receipt_gate), E_NOT_INITIALIZED);
        let reg = borrow_global_mut<Registry>(@receipt_gate);
        assert!(signer::address_of(authority) == reg.admin, E_NOT_ADMIN);
        assert!(vector::length(&hash) == 32, E_BAD_HASH);
        assert!(!table::contains(&reg.receipts, hash), E_ALREADY_REGISTERED);
        table::add(&mut reg.receipts, hash, Receipt { amount, payee, expires_at, used: false });
    }

    // ---------------- gate ----------------

    /// Bytes the authority signs: DOMAIN || hash || bcs(amount) || bcs(payee) || bcs(expires_at).
    public fun receipt_message(hash: vector<u8>, amount: u64, payee: address, expires_at: u64): vector<u8> {
        let m = DOMAIN;
        vector::append(&mut m, hash);
        vector::append(&mut m, bcs::to_bytes(&amount));
        vector::append(&mut m, bcs::to_bytes(&payee));
        vector::append(&mut m, bcs::to_bytes(&expires_at));
        m
    }

    fun check(reg: &Registry, hash: vector<u8>, amount: u64, payee: address, signature: vector<u8>): u64 {
        if (!table::contains(&reg.receipts, hash)) return E_UNKNOWN_RECEIPT;
        let r = table::borrow(&reg.receipts, hash);
        if (r.used) return E_RECEIPT_USED;
        if (timestamp::now_seconds() >= r.expires_at) return E_RECEIPT_EXPIRED;
        if (amount != r.amount) return E_AMOUNT_MISMATCH;
        if (payee != r.payee) return E_PAYEE_MISMATCH;
        if (vector::length(&signature) != 64) return E_BAD_SIGNATURE;
        let sig = ed25519::new_signature_from_bytes(signature);
        let pk = ed25519::new_unvalidated_public_key_from_bytes(reg.authority_pubkey);
        let msg = receipt_message(hash, r.amount, r.payee, r.expires_at);
        if (!ed25519::signature_verify_strict(&sig, &pk, msg)) return E_BAD_SIGNATURE;
        PASS
    }

    #[view]
    /// 0 = PASS, otherwise the error code execute_gated would abort with.
    public fun validate_payment(hash: vector<u8>, amount: u64, payee: address, signature: vector<u8>): u64 acquires Registry {
        if (!exists<Registry>(@receipt_gate)) return E_NOT_INITIALIZED;
        check(borrow_global<Registry>(@receipt_gate), hash, amount, payee, signature)
    }

    /// Payer pays `amount` mUSD to `payee` only if the receipt passes every check.
    /// The receipt is marked used *before* funds move; any abort reverts both.
    public entry fun execute_gated(
        payer: &signer,
        hash: vector<u8>,
        amount: u64,
        payee: address,
        signature: vector<u8>,
    ) acquires Registry, MockUSD {
        assert!(exists<Registry>(@receipt_gate), E_NOT_INITIALIZED);
        let reg = borrow_global_mut<Registry>(@receipt_gate);
        let verdict = check(reg, hash, amount, payee, signature);
        assert!(verdict == PASS, verdict);
        table::borrow_mut(&mut reg.receipts, hash).used = true; // consume first
        reg.total_paid = reg.total_paid + amount;
        let metadata = borrow_global<MockUSD>(@receipt_gate).metadata;
        primary_fungible_store::transfer(payer, metadata, payee, amount);
    }

    // ---------------- views ----------------

    #[view]
    public fun is_used(hash: vector<u8>): bool acquires Registry {
        let reg = borrow_global<Registry>(@receipt_gate);
        table::contains(&reg.receipts, hash) && table::borrow(&reg.receipts, hash).used
    }

    #[view]
    public fun is_registered(hash: vector<u8>): bool acquires Registry {
        table::contains(&borrow_global<Registry>(@receipt_gate).receipts, hash)
    }

    #[view]
    public fun token_metadata(): Object<Metadata> acquires MockUSD {
        borrow_global<MockUSD>(@receipt_gate).metadata
    }

    #[view]
    public fun balance(owner: address): u64 acquires MockUSD {
        primary_fungible_store::balance(owner, borrow_global<MockUSD>(@receipt_gate).metadata)
    }

    #[view]
    public fun total_paid(): u64 acquires Registry {
        borrow_global<Registry>(@receipt_gate).total_paid
    }
}
