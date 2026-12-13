# Separate test participant. The only input is a stream of synthetic requests.
require "json"

def valid_id?(v)
  v.is_a?(String) && !v.strip.empty?
end

def ms?(v)
  v.is_a?(Integer) && v.between?(0, 9007199254740991)
end

def decide(capture, policy, step = nil, operations = {}, owners = {})
  errors = []
  receipt = capture["receipt"]
  payment = capture["payment"]
  records = [receipt, payment].compact
  errors << "receipt" unless receipt
  amount = receipt&.fetch("amountMinor", nil)
  amount = receipt&.fetch("capturedAmountMinor", nil) if amount.nil?
  amount = payment&.fetch("amountMinor", nil) if amount.nil? && policy == "receipt-or-payment"
  unless amount.is_a?(String) && amount.match?(/\A(?:0|[1-9][0-9]*)\z/) && amount == capture["expectedAmountMinor"]
    errors << "amount"
  end
  tx = capture["expectedTransactionId"]
  if step || capture.key?("expectedTransactionId") || records.any? { |r| r.key?("transactionId") || r.key?("currency") }
    errors << "transactionId" unless valid_id?(tx) && records.all? { |r| r["transactionId"] == tx }
    errors << "currency" unless records.all? { |r| r["currency"] == "USD" }
  end
  return {mayContinue: errors.empty?, failedChecks: errors} unless step

  now = step["nowMs"]
  window = step["maxAgeMs"]
  op = step["operationId"]
  ok = valid_id?(op) && ms?(now) && ms?(window)
  errors << "useContext" unless ok
  ids = records.map { |r| r["evidenceId"] }
  errors << "evidenceId" unless ids.uniq.size == ids.size && ids.all? { |id| valid_id?(id) }
  records.each do |r|
    t = r["issuedAtMs"]
    if !ms?(t)
      errors << "issuedAtMs"
    elsif ok
      errors << "futureEvidence" if t > now
      errors << "staleEvidence" if now - t > window
    end
  end
  use = "rejected"
  if errors.empty?
    identity = [capture, policy]
    if ids.any? { |id| owners.key?(id) && owners[id] != op }
      errors << "duplicateEvidence"
    elsif operations.key?(op)
      if operations[op] == identity
        use = "retry"
      else
        errors << "retryConflict"
      end
    else
      operations[op] = identity
      ids.each { |id| owners[id] = op }
      use = "first-use"
    end
  end
  {mayContinue: errors.empty?, failedChecks: errors.uniq, use: use}
end

STDIN.each_line do |line|
  row = JSON.parse(line)
  data = row.fetch("input")
  policy = row.fetch("policy")
  raise "unexpected request" unless row.keys.sort == %w[id input policy] &&
    %w[receipt-only receipt-or-payment].include?(policy)
  decision = if data.key?("attempts")
    operations = {}
    owners = {}
    {attempts: data["attempts"].map { |s| decide(s.fetch("capture"), policy, s, operations, owners) }}
  else
    decide(data, policy)
  end
  puts JSON.generate(id: row.fetch("id"), policy: policy, decision: decision)
end
