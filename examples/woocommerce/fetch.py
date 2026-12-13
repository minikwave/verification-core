"""Fetch only the four pinned, unmodified WooCommerce files for this test."""
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen
import time

COMMIT = "aada54f1a9169e352e1bb32be99a5949dbafe6d7"
FILES = {
    "plugins/woocommerce/includes/gateways/paypal/includes/class-wc-gateway-paypal-ipn-handler.php": "0f8049b85696f7b5dd80008672758ac296dab6bb6651742f50725e1fcee0c4ad",
    "plugins/woocommerce/includes/gateways/paypal/includes/class-wc-gateway-paypal-response.php": "020500c3b34419c16aff4a924dacc22578bb0e9e41e324c533479eec4c884166",
    "plugins/woocommerce/src/Enums/OrderStatus.php": "8276ca9addfa6a94decfdf7f1fc78b3071c6e2ccb992b68a8977f235b5591dce",
    "plugins/woocommerce/src/Gateways/PayPal/Constants.php": "da38e01f1ff6ff978c07a9424accb7385e522cb77c1cb966d9c211443bc3ee10"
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
    print("WOO SOURCE 11.3.2", COMMIT, "four SHA-256 checks passed")
