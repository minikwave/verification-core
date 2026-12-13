# WooCommerce PayPal Standard IPN experiment

What does the payment gateway check, and what must an application add before reusing evidence? This is a synthetic interoperability test maintained here. WooCommerce did not submit these results. No WordPress installation, merchant account, store order or payment is involved.

## Reproduce

Use a trusted checkout at the repository root with Docker BuildKit. The first build needs Docker images, Debian packages and four source files from GitHub. Use a new output directory.

```sh
docker build --no-cache --progress=plain -f Dockerfile.woocommerce --target export --output type=local,dest=./woo-result .
```

Inspect `review.json` for the original gate, the result after amount selection, and every final decision. The export also contains the two policy reports and the redacted audit. To keep a complete replay locally retain the original requests, round and responses separately using the reviewer stage. A default build produces only a commit marker. Railway uses this Dockerfile in a dedicated test build. The normal package regression suite runs separately.

## What actually runs

1. The issuer uses the [input-only protocol](../../exchange/README.md). The participant gets just the contract, license and 104 unlabeled requests. It gets no expected answers, JavaScript package, TypeScript implementation, other client or scoring program.
2. [fetch.py](fetch.py) checks the SHA-256 of four files from [WooCommerce 11.3.2](https://github.com/woocommerce/woocommerce/tree/aada54f1a9169e352e1bb32be99a5949dbafe6d7) before running PHP. WooCommerce retains its upstream license. Its source is fetched at build time and is not bundled in this repository or the result image.
3. [gateway.php](gateway.php) calls the unmodified [valid_response](https://github.com/woocommerce/woocommerce/blob/aada54f1a9169e352e1bb32be99a5949dbafe6d7/plugins/woocommerce/includes/gateways/paypal/includes/class-wc-gateway-paypal-ipn-handler.php) entry point in a fresh PHP process. It performs order lookup and key checking, dispatches a completed IPN, checks transaction type, currency, gross amount and receiver, and records an order transition. WordPress hooks, logging, translations, cleaning of synthetic strings and the pending order store are test doubles. The probe observes a completion request or hold. It makes no external payment call. It starts **after** IPN authentication and does not test PayPal delivery, authenticity, a live store, persistence or real order idempotency.
4. [participant.py](participant.py) projects each receipt onto an IPN. Unbound cases use USD. Missing receipt or unusable amount means the step cannot be mapped. Never fabricate a zero. Under the supplemental policy only, when both receipt amount fields are absent or null, try the payment amount with the original receipt. An unrepresented step or a gateway veto cannot pass. Controls exercise native receiver and order-key vetoes even when all application fields agree.
5. The adapter also compares exact minor-unit strings, binds **all** supplied records to the expected transaction and currency, and maintains an in-memory operation ledger within each request. Native probes are side-effect-free simulations on fresh orders even for retries. Never run this harness against a real checkout or trigger effects before the full decision.
6. The separate Python reviewer re-scores the returned bytes against fixed data, checks every reason and use classification, then totals the trace. No submitted command is executed. The trace is test instrumentation and is not signed.

## Interpreting the 52 cases per policy

Each policy has 32 single captures and 20 sequences with 43 steps. For the first two rows below, a case is unmapped if even one step has no IPN. Otherwise compare continuation only across **every** step. These numbers describe this projection on the published synthetic inputs, not WooCommerce pass rates, bugs or real-world payment accuracy.

| Comparison | Same gate | Different gate | Unmapped |
| --- | ---: | ---: | ---: |
| Receipt IPN before supplementation, either policy | 17 | 23 | 12 |
| After selecting supplemental amounts when allowed | 19 | 27 | 6 |

The full adapter scored **52/52 for each policy** including unmapped steps that had to stop. PHP ran for 62/75 strict and 69/75 supplemental steps. The other 13 and 6 steps were held before the native call. A single case can contain several steps.

Each `WOO CASE` line has policy, public case ID, original gate, routed gate, final permission and use. C means completion was requested, H means held, - means no representation. Y and N mean continue and stop. For sequences F means first use, T retry and R rejection. For example, another-operation has three individually valid probes but only the first use and the retry of the original request may continue. The middle request must stop.

The output establishes compatibility of this adapter with a finite corpus. It cannot demonstrate independent adoption, author identity, financial settlement, production safety or durable concurrency.
