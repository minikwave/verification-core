package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestWrongPolicyRegression(t *testing.T) {
	// Case payment-fallback. A tool that ignores the policy would continue twice.
	const input = `{"expectedAmountMinor":"200","receipt":{},"payment":{"amountMinor":"200"}}`
	for _, policy := range []string{strict, fallback} {
		var b bytes.Buffer
		if err := run(strings.NewReader(input), &b, policy); err != nil {
			t.Fatal(err)
		}
		var got decision
		if json.Unmarshal(b.Bytes(), &got) != nil || got.Allowed != (policy == fallback) ||
			(policy == strict && strings.Join(got.Errors, ",") != "amount") {
			t.Fatalf("%s decision mismatch", policy)
		}
	}
}

func TestMalformed(t *testing.T) {
	for _, raw := range []string{`{"receipt":{"amountMinor":"1","amountMinor":"2"}}`, `{} {}`, `[]`, `{"attempts":[]}`, `{"attempts":[{"capture":{}},null]}`, strings.Repeat(" ", 1<<20) + "{}"} {
		var out bytes.Buffer
		if run(strings.NewReader(raw), &out, strict) == nil || out.Len() != 0 {
			t.Fatal("accepted invalid document or wrote partial response")
		}
	}
	if run(strings.NewReader("{}"), &bytes.Buffer{}, "unknown") == nil {
		t.Fatal("accepted unknown policy")
	}
}

func TestAtomicReservation(t *testing.T) {
	const raw = `{"attempts":[
     {"operationId":"a","nowMs":9,"maxAgeMs":5,"capture":{"expectedAmountMinor":"3","expectedTransactionId":"tx","receipt":{"currency":"USD","amountMinor":"3","transactionId":"tx","evidenceId":"r","issuedAtMs":4},"payment":{"currency":"EUR","transactionId":"tx","evidenceId":"p","issuedAtMs":4}}},
     {"operationId":"b","nowMs":9,"maxAgeMs":5,"capture":{"expectedAmountMinor":"3","expectedTransactionId":"tx","receipt":{"currency":"USD","amountMinor":"3","transactionId":"tx","evidenceId":"r","issuedAtMs":4}}},
     {"operationId":"b","nowMs":10,"maxAgeMs":5,"capture":{"expectedAmountMinor":"3","expectedTransactionId":"tx","receipt":{"currency":"USD","amountMinor":"3","transactionId":"tx","evidenceId":"r","issuedAtMs":4}}}
    ]}`
	var b bytes.Buffer
	if err := run(strings.NewReader(raw), &b, strict); err != nil {
		t.Fatal(err)
	}
	var results map[string][]decision
	if json.Unmarshal(b.Bytes(), &results) != nil {
		t.Fatal("invalid response")
	}
	a := results["attempts"]
	if len(a) != 3 || a[0].Allowed || a[1].Use != "first-use" || a[2].Allowed || strings.Join(a[2].Errors, ",") != "staleEvidence" {
		t.Fatal("partial reservation or stale retry")
	}
}
