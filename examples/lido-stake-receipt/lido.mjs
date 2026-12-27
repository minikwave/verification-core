// Lido mainnet addresses and event topics.
// Source: https://docs.lido.fi/deployed-contracts/ (Lido protocol v4.1.0, read 2026-12-27).
export const CHAIN_ID = 1;
export const STETH = "0xae7ab96520de3a18e5e111b5eaab095312d7fe84";   // Lido and stETH token (proxy)
export const WSTETH = "0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0";  // wstETH token
export const WITHDRAWAL_QUEUE = "0x889edc2edab5f40e902b864ad4d7ade8e412f9b1"; // WithdrawalQueueERC721 (proxy)

// keccak256 of the event signatures (computed with `cast keccak`).
export const TOPIC = {
  Submitted: "0x96a25c8ce0baabc1fdefd93e9ed25d8e092a3332f3aa9a41722b5697231d1d1a",       // Submitted(address,uint256,address)
  Transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",        // Transfer(address,address,uint256)
  TransferShares: "0x9d9c909296d9c674451c0c24f02cb64981eb3b727f99865939192f880a755dcb",  // TransferShares(address,address,uint256)
  WithdrawalRequested: "0xf0cb471f23fb74ea44b8252eb1881a2dca546288d9f6e90d1a0e82fe0ed342ab", // (uint256,address,address,uint256,uint256)
  WithdrawalClaimed: "0x6ad26c5e238e7d002799f9a5db07e81ef14e37386ae03496d7a7ef04713e145b",   // (uint256,address,address,uint256)
};

// getWithdrawalStatus(uint256[]) selector.
export const SELECTOR_GET_WITHDRAWAL_STATUS = "0xb8c4b85a";

export const word = (hex, i) => hex.slice(2 + 64 * i, 2 + 64 * (i + 1));
export const toAddr = w => "0x" + w.slice(-40).toLowerCase();
export const toUint = w => BigInt("0x" + (w.replace(/^0x/, "") || "0")).toString();
