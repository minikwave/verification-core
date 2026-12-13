// The fixture adapter models authenticated USD inputs. Each stdin document
// gets its own in-memory ledger. It never contacts a payment provider.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"os"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

type object = map[string]any
type decision struct {
	Allowed bool     `json:"mayContinue"`
	Errors  []string `json:"failedChecks"`
	Use     string   `json:"use,omitempty"`
}

type ledger struct {
	owners map[string]string
	claims map[string]string
}

const strict = "receipt-only"
const fallback = "receipt-or-payment"

var minor = regexp.MustCompile(`^(0|[1-9][0-9]*)$`)
var invalid = errors.New("invalid synthetic input or policy")

func identifier(v any) bool {
	s, ok := v.(string)
	return ok && strings.TrimSpace(s) != ""
}

func millis(v any) bool {
	n, ok := v.(float64)
	return ok && n >= 0 && n < 1<<53 && math.Trunc(n) == n
}

func has(o object, k string) bool { _, ok := o[k]; return ok }

func (l ledger) decide(data, context object, policy string) decision {
	failed := map[string]bool{}
	result := decision{Errors: []string{}}
	receipt, _ := data["receipt"].(object)
	payment, _ := data["payment"].(object)
	if receipt == nil {
		failed["receipt"] = true
	}
	amounts := []any{receipt["amountMinor"], receipt["capturedAmountMinor"]}
	if policy == fallback {
		amounts = append(amounts, payment["amountMinor"])
	}
	expected, _ := data["expectedAmountMinor"].(string)
	var actual any
	for _, amount := range amounts {
		if amount != nil {
			actual = amount
			break
		}
	}
	if !minor.MatchString(expected) || actual != expected {
		failed["amount"] = true
	}

	tx, _ := data["expectedTransactionId"].(string)
	bind, reuse := has(data, "expectedTransactionId"), context != nil
	var records []object
	for _, key := range []string{"receipt", "payment"} {
		if data[key] == nil {
			continue
		}
		record, _ := data[key].(object)
		records = append(records, record)
		bind = bind || has(record, "currency") || has(record, "transactionId")
		reuse = reuse || has(record, "evidenceId") || has(record, "issuedAtMs")
	}
	if bind || reuse {
		if !identifier(tx) {
			failed["transactionId"] = true
		}
		for _, r := range records {
			if r["transactionId"] != tx {
				failed["transactionId"] = true
			}
			if r["currency"] != "USD" {
				failed["currency"] = true
			}
		}
	}
	if reuse {
		result.Use = "rejected"
		op, _ := context["operationId"].(string)
		now, _ := context["nowMs"].(float64)
		ttl, _ := context["maxAgeMs"].(float64)
		if !identifier(op) || !millis(context["nowMs"]) || !millis(context["maxAgeMs"]) {
			failed["useContext"] = true
		}
		ids := map[string]bool{}
		identity := [][2]any{}
		for _, r := range records {
			id, _ := r["evidenceId"].(string)
			if !identifier(id) || ids[id] {
				failed["evidenceId"] = true
			}
			ids[id] = true
			issued, _ := r["issuedAtMs"].(float64)
			identity = append(identity, [2]any{id, issued})
			if failed["useContext"] {
				continue
			}
			switch {
			case !millis(r["issuedAtMs"]):
				failed["issuedAtMs"] = true
			case issued > now:
				failed["futureEvidence"] = true
			case now-issued > ttl:
				failed["staleEvidence"] = true
			}
		}
		// Check every record before reserving any ID. The clock may advance
		// between retries. The evidence and operation must remain identical.
		if len(failed) == 0 {
			key, err := json.Marshal([]any{tx, expected, policy, identity, amounts})
			if err != nil {
				failed["ledger"] = true
			}
			for id := range ids {
				if owner, ok := l.owners[id]; ok && owner != op {
					failed["duplicateEvidence"] = true
				}
			}
			if len(failed) == 0 {
				if prev, seen := l.claims[op]; seen {
					if prev != string(key) {
						failed["retryConflict"] = true
					} else {
						result.Use = "retry"
					}
				} else {
					for id := range ids {
						l.owners[id] = op
					}
					l.claims[op] = string(key)
					result.Use = "first-use"
				}
			}
		}
	}
	for k := range failed {
		result.Errors = append(result.Errors, k)
	}
	sort.Strings(result.Errors)
	result.Allowed = len(failed) == 0
	return result
}

// Reject duplicate JSON keys at every level, including conflicting amounts.
func value(d *json.Decoder, depth int) (any, error) {
	if depth > 24 {
		return nil, invalid
	}
	token, err := d.Token()
	if err != nil {
		return nil, invalid
	}
	switch token {
	case json.Delim('{'):
		out := object{}
		for d.More() {
			k, err := d.Token()
			key, ok := k.(string)
			if err != nil || !ok || has(out, key) {
				return nil, invalid
			}
			out[key], err = value(d, depth+1)
			if err != nil {
				return nil, err
			}
		}
		_, err = d.Token()
		return out, err
	case json.Delim('['):
		out := []any{}
		for d.More() {
			item, err := value(d, depth+1)
			if err != nil {
				return nil, err
			}
			out = append(out, item)
		}
		_, err = d.Token()
		return out, err
	}
	return token, nil
}

func run(input io.Reader, output io.Writer, policy string) error {
	const limit = 1 << 20
	if policy != strict && policy != fallback {
		return invalid
	}
	raw, err := io.ReadAll(io.LimitReader(input, limit+1))
	if err != nil || len(raw) > limit || !utf8.Valid(raw) || !json.Valid(raw) {
		return invalid
	}
	decoded, err := value(json.NewDecoder(bytes.NewReader(raw)), 0)
	request, ok := decoded.(object)
	if err != nil || !ok {
		return invalid
	}
	state := ledger{map[string]string{}, map[string]string{}}
	enc := json.NewEncoder(output)
	if !has(request, "attempts") {
		return enc.Encode(state.decide(request, nil, policy))
	}
	attempts, ok := request["attempts"].([]any)
	if !ok || len(attempts) == 0 || len(request) != 1 {
		return invalid
	}
	results := []decision{}
	for _, attempt := range attempts {
		row, _ := attempt.(object)
		data, ok := row["capture"].(object)
		if !ok {
			return invalid
		}
		results = append(results, state.decide(data, row, policy))
	}
	return enc.Encode(map[string][]decision{"attempts": results})
}

func main() {
	policy, ok := os.LookupEnv("VERIFICATION_CORE_CAPTURE_POLICY")
	if !ok {
		policy = fallback
	}
	if run(os.Stdin, os.Stdout, policy) != nil {
		os.Stderr.WriteString("invalid synthetic input or policy\n")
		os.Exit(2)
	}
}
