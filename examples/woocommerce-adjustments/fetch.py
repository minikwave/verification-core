"""Fetch only the four pinned, unmodified WooCommerce files for this test."""
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen
import time

COMMIT = "aada54f1a9169e352e1bb32be99a5949dbafe6d7"
FILES = {
    "plugins/woocommerce/includes/wc-order-functions.php": "3159a78218ce753fa316b75d7ee15e9339a376baa0ca87f9f75fcf7752e302a2",
    "plugins/woocommerce/includes/class-wc-form-handler.php": "f0c5567d120fe1efcb1f528cb72d83f0d3a7b0aa70c27270abeabcdb243416d8",
    "plugins/woocommerce/src/Enums/PaymentGatewayFeature.php": "a2e76be99e17b47f34b089a9601e32037c285ebc9fec39f3c321891700a6e248",
    "plugins/woocommerce/src/Enums/OrderStatus.php": "8276ca9addfa6a94decfdf7f1fc78b3071c6e2ccb992b68a8977f235b5591dce"
}


def fetch(path):
    for attempt in range(3):
        try:
            with urlopen(f"https://raw.githubusercontent.com/woocommerce/woocommerce/{COMMIT}/{path}",
                         timeout=25) as response:
                return response.read(65537)
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2)


if __name__ == "__main__":
    target = Path(__file__).resolve().parent / "wc"
    target.mkdir(exist_ok=True)
    for path, expected in FILES.items():
        local = target / Path(path).name
        blob = local.read_bytes() if local.exists() else fetch(path)
        if sha256(blob).hexdigest() != expected:
            raise SystemExit(f"Unexpected WooCommerce source: {path}")
        if not local.exists():
            with local.open("xb") as f:
                f.write(blob)
    print("ADJUST SOURCE 11.3.2", COMMIT, "four SHA-256 checks passed")
