# Damla · month three verification

## Reproduce

Use Node 24, run `npm ci` and `npm test`. For an isolated local demo, run
`DAMLA_DB=:memory: DAMLA_MAINNET_ENABLED=0 DAMLA_TESTNET_TREASURY_SECRET='' npm run dev`
and open http://localhost:8944/app.html. The in-memory demo loses history on exit. Use only test accounts, testnet assets and a private, dedicated bot for acceptance.

### Basket execution

Choose two or three different assets by code and issuer, or use native XLM. Enter positive integer shares totaling 100. Each window divides the USDC budget in units of 0.0000001, with any rounding remainder assigned to the last asset. There is no rebalancing. Review each leg and the setup fee and temporary XLM reserve. Verify the connected wallet and network. One setup transaction authorizes only the reviewed hashes. Each window is one transaction with multiple operations. A skipped or failed window spends no USDC. A failed submission can cost a channel fee.

Run `npm run proof:basket` to create temporary testnet accounts and a synthetic market and to write a report after all assertions pass. This takes several minutes and needs Friendbot, Horizon and test USDC liquidity. The script removes the synthetic offer after approval and submits the first envelope directly so that Stellar can reject its second leg. It compares wallet balances, restores liquidity and lets the scheduler reconcile and process the remaining three windows. It checks cleanup and the six-USDC cost basis. The SDK signs setup with an ephemeral key. The script does not exercise the extension.

The basket tests also exercise missing liquidity before funding, expired windows, altered operations, fee-bump receipts and a three-asset planner flow using a simulated wallet.

### Portfolio

My Plans aggregates successful purchases across all finalized plans on the selected network, regardless of list pagination. Spend and quantity use seven-decimal integers. Average cost equals total spend divided by acquired units, and allocation is a share of historical cost. Quantities represent gross purchases through Damla. Transfers, external sales and fees are excluded.

For each asset the API requests a reverse strict-send path for the entire acquired quantity into the configured USDC issuer. Estimated P/L equals the quoted proceeds minus cost. The time shown is the quote request time. Quotes can be reused for 60 seconds. Each quote is independent and combined proceeds are illustrative. If a receipt or quote is missing, affected estimates and the aggregate value and P/L are withheld. The dashboard never authorizes a purchase.

### Alerts and release acceptance

Follow [Telegram setup and verification](TELEGRAM.md). Offline tests use a mock transport. Confirm real delivery and capture redacted evidence before describing the integration as live. The separate alert consent signature does not authorize purchases.

Before releasing the site, record an actual testnet Freighter approval and capture the connected dashboard, on-chain receipts and notification results. Deploy the matching API before the frontend. Historical single-asset clients cannot display basket receipts. Keep mainnet disabled. No independent audit, real-user interviews or production rollout is implied by these tests.
