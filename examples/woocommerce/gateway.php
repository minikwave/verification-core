<?php
// One PHP process per notification. The upstream handler can exit on hold.
// These doubles supply the WordPress environment and observe order writes.
declare(strict_types=1);
define('ABSPATH', __DIR__ . '/');
require __DIR__ . '/wc/OrderStatus.php';
require __DIR__ . '/wc/Constants.php';
require __DIR__ . '/wc/class-wc-gateway-paypal-ipn-handler.php';

function add_action(...$unused) {}
function __($message, $domain) { return $message; }
function wc_clean($s) { return $s; }
function wc_get_is_paid_statuses() { return ['processing', 'completed']; }
function wc_get_order($id) { return $id === 31 ? $GLOBALS['order'] : false; }
function WC() { return (object) []; }
final class WC_Gateway_Paypal {
    public static function log(...$unused) {}
}
final class SyntheticOrder {
    public string $outcome = 'not-processed';
    public bool $amountVisited = false;
    public bool $saved = false;
    public string $txn = '';

    public function __construct(private string $total) {}
    public function get_id() { return 31; }
    public function get_order_key() { return 'synthetic-order'; }
    public function get_currency() { return 'USD'; }
    public function get_total() {
        $this->amountVisited = true;
        return $this->total;
    }
    public function has_status($values) { return in_array('pending', (array) $values, true); }
    public function set_transaction_id($id) { $this->txn = $id; }
    public function update_meta_data($key, $value) {}
    public function save() { $this->saved = true; }
    public function add_order_note($note) {}
    public function update_status($status, $message) {
        if ($status !== 'on-hold') throw new LogicException('Unexpected transition');
        $this->outcome = 'held';
    }
    public function payment_complete($id) {
        if (!$this->saved || $this->txn !== $id || !$this->amountVisited) {
            throw new LogicException('Unexpected completion path');
        }
        $this->outcome = 'completed';
    }
}

$input = json_decode(stream_get_contents(STDIN), true, 12, JSON_THROW_ON_ERROR);
$order = new SyntheticOrder($input['total']);
$handler = new WC_Gateway_Paypal_IPN_Handler(true, 'merchant@example.invalid');
register_shutdown_function(static function () use ($order) {
    if (error_get_last() !== null) exit(2);
    echo json_encode(['outcome' => $order->outcome, 'amountVisited' => $order->amountVisited],
        JSON_THROW_ON_ERROR), "\n";
});
// Start at the public post-authentication boundary. No HTTP endpoint is called.
$handler->valid_response([
    'custom' => json_encode(['order_id' => 31, 'order_key' => $input['key']], JSON_THROW_ON_ERROR),
    'payment_status' => 'Completed',
    'txn_type' => 'web_accept',
    'mc_gross' => $input['gross'],
    'mc_currency' => $input['currency'],
    'txn_id' => $input['txn'],
    'receiver_email' => $input['receiver'],
]);
