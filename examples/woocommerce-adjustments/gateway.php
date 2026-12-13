<?php
// Disposable CLI harness. Only WooCommerce chooses the order transition.
// WordPress, a pending/paid order, storage and the payment provider are local doubles.
declare(strict_types=1);
define('ABSPATH', __DIR__ . '/');
function add_action(...$args) {}
function add_filter(...$args) {}
function did_action($name) { return 1; }
function doing_action($name) { return false; }
function apply_filters($name, $value, ...$args) { return $value; }
function do_action($name, ...$args) {
    if (in_array($name, ['woocommerce_order_fully_refunded','woocommerce_order_partially_refunded',
                         'woocommerce_cancelled_order'], true)) $GLOBALS['events'][] = $name;
}
function wp_parse_args($args, $defaults) { return array_merge($defaults, $args); }
function wp_verify_nonce($nonce, $action) { return $nonce === 'fixture' && $action === 'woocommerce-cancel_order'; }
function wp_unslash($value) { return $value; }
function wc_nocache_headers() {}
function wc_add_notice(...$args) {}
function current_user_can($cap, $id) { return $cap === 'cancel_order' && $id === 31 && $GLOBALS['canCancel']; }
function get_current_user_id() { return 7; }
function absint($n) { return abs((int) $n); }
function __($s, $domain) { return $s; }
class WP_Error {
    public function __construct(private $code, private $message) {}
    public function get_error_message() { return $this->message; }
}
function is_wp_error($v) { return $v instanceof WP_Error; }
function WC() { return $GLOBALS['runtime']; }
function wc_get_container() { return WC(); }
class Fixture {
    public $order_factory;
    public $session;
    public function __construct() { $this->session = $this->order_factory = $this; }
    public function set(...$args) {}
    public function get($type) { return $this; }
    public function feature_is_enabled() { return false; }
    public function get_order($id) { return $id === 31 ? $GLOBALS['order'] : false; }
}
class WC_Order {
    public function __construct(public string $status, private string $remaining) {}
    public function get_id() { return 31; }
    public function get_order_key() { return 'order-31'; }
    public function get_currency() { return 'USD'; }
    public function get_payment_method() { return 'fixture'; }
    public function get_prices_include_tax() { return false; }
    public function get_remaining_refund_amount() { return $this->remaining; }
    public function get_remaining_refund_items() { return 0; }
    public function set_date_modified($value) {}
    public function save() {}
    public function has_status($list) { return in_array($this->status, (array)$list, true); }
    public function update_status($status, ...$args) { $this->status = $status; }
}
class WC_Order_Refund {
    private $amount;
    public function __construct($id) {}
    public function set_currency($currency) {}
    public function set_amount($amount) { $this->amount = $amount; }
    public function get_amount() { return $this->amount; }
    public function get_reason() { return ''; }
    public function get_id() { return 57; }
    public function set_parent_id($id) {}
    public function set_refunded_by($actor) {}
    public function set_prices_include_tax($tax) {}
    public function update_taxes() {}
    public function calculate_totals($tax) {}
    public function set_total($total) {}
    public function set_refunded_payment($flag) {}
    public function save() { return 57; }
    public function delete(...$args) {}
}
class WC_Payment_Gateways {
    public static function instance() { return new self; }
    public function payment_gateways() { return ['fixture' => $this]; }
    public function supports($feature) { return $feature === 'refunds'; }
    public function process_refund($order, $amount, $reason) {
        $GLOBALS['gateway'][] = [$order, $amount];
        return $GLOBALS['accept'];
    }
}

require __DIR__ . '/wc/OrderStatus.php';
require __DIR__ . '/wc/PaymentGatewayFeature.php';
require __DIR__ . '/wc/wc-order-functions.php';
require __DIR__ . '/wc/class-wc-form-handler.php';
$x = json_decode(stream_get_contents(STDIN), true, 8, JSON_THROW_ON_ERROR);
$events = $gateway = [];
$canCancel = $x['permission'] ?? true;
$accept = $x['accept'] ?? true;
$runtime = new Fixture;
$order = new WC_Order($x['status'], $x['remaining']);
if ($x['action'] === 'cancel') {
    $_GET = ['cancel_order'=>'yes','order'=>'order-31','order_id'=>'31','_wpnonce'=>'fixture'];
    WC_Form_Handler::cancel_order();
} elseif ($x['action'] === 'refund') {
    $result = wc_create_refund(['amount'=>$x['amount'], 'order_id'=>31, 'refund_payment'=>true]);
} else {
    throw new LogicException('Unknown action');
}
echo json_encode(['events'=>$events, 'gateway'=>$gateway, 'status'=>$order->status], JSON_THROW_ON_ERROR), "\n";
