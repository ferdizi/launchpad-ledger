// Optional shared proxy for the live-refresh mode.
// Set this to the deployed CoinGecko proxy base URL (no trailing slash),
// e.g. "https://long-tail-proxy.example". Empty = visitors use their own
// proxy URL or their own CoinGecko key. The snapshot dataset in
// data/survival.json needs no proxy and no key.
export const PROXY_BASE = "https://long-tail-coingecko-proxy.vercel.app";
