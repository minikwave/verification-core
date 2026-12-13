# WooCommerce refunds and unpaid cancellations

Run from the repository root with Docker BuildKit and an empty destination.

```sh
docker build --no-cache --progress=plain -f Dockerfile.adjustments --target export --output type=local,dest=./adjustment-result .
```

The default target emits a commit marker. The optional export returns synthetic requests, original replies and a verified report. No credentials are needed. The build downloads the base images, Python and four source files pinned to WooCommerce 11.3.2 with SHA-256 verification. Upstream files retain their upstream license and are fetched at build time.

## Boundaries

- The issuer strips expected codes and case labels, randomizes order and assigns fresh IDs. Each client receives only requests, the four unchanged upstream files and three harness files. No verification-core code, TypeScript reference, grading logic or expected answers enter the participant.
- PHP invokes [wc_create_refund and wc_refund_payment](https://github.com/woocommerce/woocommerce/blob/aada54f1a9169e352e1bb32be99a5949dbafe6d7/plugins/woocommerce/includes/wc-order-functions.php) for refunds, including the last partial that closes the balance. It invokes [WC_Form_Handler::cancel_order](https://github.com/woocommerce/woocommerce/blob/aada54f1a9169e352e1bb32be99a5949dbafe6d7/plugins/woocommerce/includes/class-wc-form-handler.php) for an unpaid customer cancellation. This is not a provider authorization void or a reversal. The WooCommerce PayPal IPN refund handler alone skips partial refunds.
- The harness replaces WordPress, session and user checks, database objects and the remote payment gateway. It observes the upstream hooks, order status and the local process_refund call. It passes no line items, tax, shipping or stock changes. Test currency is USD, order 31, and the original amount is limited to ten decimal digits in cents. This harness is intentionally unsuitable for serving HTTP traffic or moving money.
- Python uses a fresh SQLite database per case and a separate process per step. It commits the reservation before calling PHP. An unknown reply stays pending. The recovery control saves a local, request-bound observation, exits after the call, rejects empty and unrelated observations and confirms the stored one. This simulates reconciliation. It cannot authenticate provider evidence or establish production crash safety.
- Two identical 300-cent calls are possible in the unguarded control with 1000 then 700 cents remaining. The application layer distinguishes a replay from another authorized partial refund. A separate eight-process test checks one native call. These probes measure the harness and adapter together. They do not demonstrate a defect in WooCommerce.
- The reviewer sees only response data and the issuer's fixed [contract](../../conformance/order-adjustment-v1/README.md). It checks every invocation, code, state and balance. Unknown, duplicated, missing and altered results fail. Independent operators should compare policy, case and step because opaque request IDs change per run.

The separate package regression suite exercises both local and persistent JavaScript ledgers against the same data. No upstream contribution or endorsement is implied.
