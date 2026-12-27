#[test_only]
module receipt_gate::receipt_gate_tests {
    use std::signer;
    use std::vector;
    use aptos_std::ed25519;
    use aptos_framework::timestamp;
    use receipt_gate::receipt_gate as g;

    const HASH: vector<u8> = x"5ec0de015ec0de015ec0de015ec0de015ec0de015ec0de015ec0de015ec0de01";
    const OTHER: vector<u8> = x"0000000000000000000000000000000000000000000000000000000000000bad";
    const AMOUNT: u64 = 1_000_000; // 1.000000 mUSD
    const FUND: u64 = 5_000_000;
    const EXPIRES: u64 = 2_000;

    /// Sets the clock to t=1000s, initialises the gate with a fresh authority key,
    /// funds the payer, records HASH for (AMOUNT, payee, EXPIRES) and returns
    /// the authority's signature over that receipt plus the authority secret key.
    fun setup(fw: &signer, admin: &signer, payer: &signer, payee: address): (vector<u8>, ed25519::SecretKey) {
        timestamp::set_time_has_started_for_testing(fw);
        timestamp::update_global_time_for_test_secs(1_000);
        let (sk, vpk) = ed25519::generate_keys();
        g::init(admin, ed25519::validated_public_key_to_bytes(&vpk));
        g::mint_test(admin, signer::address_of(payer), FUND);
        g::record_receipt(admin, HASH, AMOUNT, payee, EXPIRES);
        let msg = g::receipt_message(HASH, AMOUNT, payee, EXPIRES);
        let sig = ed25519::signature_to_bytes(&ed25519::sign_arbitrary_bytes(&sk, msg));
        (sig, sk)
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    fun happy_path_moves_exact_amount_once(fw: &signer, admin: &signer, payer: &signer) {
        let payee = @0xB0B;
        let (sig, _sk) = setup(fw, admin, payer, payee);
        let p = signer::address_of(payer);
        assert!(g::validate_payment(HASH, AMOUNT, payee, sig) == 0, 100);
        g::execute_gated(payer, HASH, AMOUNT, payee, sig);
        assert!(g::balance(p) == FUND - AMOUNT, 101);
        assert!(g::balance(payee) == AMOUNT, 102);
        assert!(g::is_used(HASH), 103);
        assert!(g::total_paid() == AMOUNT, 104);
        assert!(g::validate_payment(HASH, AMOUNT, payee, sig) == 4, 105);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 6, location = receipt_gate::receipt_gate)]
    fun amount_plus_one_aborts(fw: &signer, admin: &signer, payer: &signer) {
        let (sig, _sk) = setup(fw, admin, payer, @0xB0B);
        g::execute_gated(payer, HASH, AMOUNT + 1, @0xB0B, sig);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 5, location = receipt_gate::receipt_gate)]
    fun expired_aborts(fw: &signer, admin: &signer, payer: &signer) {
        let (sig, _sk) = setup(fw, admin, payer, @0xB0B);
        timestamp::update_global_time_for_test_secs(EXPIRES); // now >= expires_at
        g::execute_gated(payer, HASH, AMOUNT, @0xB0B, sig);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 4, location = receipt_gate::receipt_gate)]
    fun reused_receipt_aborts(fw: &signer, admin: &signer, payer: &signer) {
        let (sig, _sk) = setup(fw, admin, payer, @0xB0B);
        g::execute_gated(payer, HASH, AMOUNT, @0xB0B, sig);
        g::execute_gated(payer, HASH, AMOUNT, @0xB0B, sig);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 7, location = receipt_gate::receipt_gate)]
    fun payee_mismatch_aborts(fw: &signer, admin: &signer, payer: &signer) {
        let (sig, _sk) = setup(fw, admin, payer, @0xB0B);
        g::execute_gated(payer, HASH, AMOUNT, @0xEE1, sig);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 8, location = receipt_gate::receipt_gate)]
    fun signature_by_other_key_aborts(fw: &signer, admin: &signer, payer: &signer) {
        let (_sig, _sk) = setup(fw, admin, payer, @0xB0B);
        let (other_sk, _) = ed25519::generate_keys();
        let msg = g::receipt_message(HASH, AMOUNT, @0xB0B, EXPIRES);
        let forged = ed25519::signature_to_bytes(&ed25519::sign_arbitrary_bytes(&other_sk, msg));
        g::execute_gated(payer, HASH, AMOUNT, @0xB0B, forged);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 8, location = receipt_gate::receipt_gate)]
    fun signature_over_different_terms_aborts(fw: &signer, admin: &signer, payer: &signer) {
        let (_sig, sk) = setup(fw, admin, payer, @0xB0B);
        // authority key, but signed over a later expiry than the one registered
        let msg = g::receipt_message(HASH, AMOUNT, @0xB0B, EXPIRES + 1);
        let wrong = ed25519::signature_to_bytes(&ed25519::sign_arbitrary_bytes(&sk, msg));
        g::execute_gated(payer, HASH, AMOUNT, @0xB0B, wrong);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 8, location = receipt_gate::receipt_gate)]
    fun malformed_signature_aborts(fw: &signer, admin: &signer, payer: &signer) {
        let (_sig, _sk) = setup(fw, admin, payer, @0xB0B);
        g::execute_gated(payer, HASH, AMOUNT, @0xB0B, vector[1u8, 2, 3]);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 3, location = receipt_gate::receipt_gate)]
    fun unknown_receipt_aborts(fw: &signer, admin: &signer, payer: &signer) {
        let (sig, _sk) = setup(fw, admin, payer, @0xB0B);
        g::execute_gated(payer, OTHER, AMOUNT, @0xB0B, sig);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 2, location = receipt_gate::receipt_gate)]
    fun re_registration_aborts(fw: &signer, admin: &signer, payer: &signer) {
        let (_sig, _sk) = setup(fw, admin, payer, @0xB0B);
        g::record_receipt(admin, HASH, AMOUNT + 5, @0xEE1, EXPIRES + 100);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 1, location = receipt_gate::receipt_gate)]
    fun non_authority_cannot_record(fw: &signer, admin: &signer, payer: &signer) {
        let (_sig, _sk) = setup(fw, admin, payer, @0xB0B);
        g::record_receipt(payer, OTHER, AMOUNT, signer::address_of(payer), EXPIRES);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    #[expected_failure(abort_code = 65540, location = aptos_framework::fungible_asset)]
    fun insufficient_balance_aborts_in_transfer(fw: &signer, admin: &signer, payer: &signer) {
        // 0 funded beyond FUND: a receipt for more than the payer holds passes the gate
        // checks but the FA withdraw aborts, and the whole tx (incl. mark-used) reverts.
        let (_sig, sk) = setup(fw, admin, payer, @0xB0B);
        let big = FUND + 1;
        g::record_receipt(admin, OTHER, big, @0xB0B, EXPIRES);
        let msg = g::receipt_message(OTHER, big, @0xB0B, EXPIRES);
        let sig = ed25519::signature_to_bytes(&ed25519::sign_arbitrary_bytes(&sk, msg));
        g::execute_gated(payer, OTHER, big, @0xB0B, sig);
    }

    #[test(fw = @aptos_framework, admin = @receipt_gate, payer = @0xA11CE)]
    fun refusals_report_codes_and_move_nothing(fw: &signer, admin: &signer, payer: &signer) {
        let payee = @0xB0B;
        let (sig, _sk) = setup(fw, admin, payer, payee);
        assert!(g::validate_payment(HASH, AMOUNT + 1, payee, sig) == 6, 200);
        assert!(g::validate_payment(HASH, AMOUNT, @0xEE1, sig) == 7, 201);
        assert!(g::validate_payment(OTHER, AMOUNT, payee, sig) == 3, 202);
        assert!(g::validate_payment(HASH, AMOUNT, payee, vector::empty()) == 8, 203);
        assert!(g::balance(signer::address_of(payer)) == FUND, 204);
        assert!(g::balance(payee) == 0, 205);
        assert!(!g::is_used(HASH), 206);
    }
}
