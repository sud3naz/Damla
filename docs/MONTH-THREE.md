# Damla · month three verification

[Verified testnet run and portfolio snapshot](PROOF-basket-testnet.md)

After one deliberate failure, three scheduled transactions acquired a total of 27.1418466 XLM and 6 synthetic DMLA for 6 test USDC. The channel was closed and no pre-authorizations remained. DMLA had no reverse quote, so the combined valuation and profit were withheld. The run began before the read timeout change below. The timeout behavior was tested separately offline.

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

### Network interruption during the first run

On 12 December 2026 UTC the [first setup](https://stellar.expert/explorer/testnet/tx/4a643b5b27e3d696307b8f6ee9aa3fe3d193e4763f663ff5d70354cfcc452465) authorized four windows. The [deliberate failure](https://stellar.expert/explorer/testnet/tx/8704de6622a9e173d525eee61bed5439971d5d46fc64ef1307e26fd98d0be37f) left all three balances unchanged. Windows [two](https://stellar.expert/explorer/testnet/tx/dc17d1f97e224a1bf4ef1aa2a0782ac3ffca80e8b0e7af2e34868867257dbdc3) and [three](https://stellar.expert/explorer/testnet/tx/821665c8f3ce7cb55e714202bbff5a270f5a77188cfde0f7f24902c721fce024) settled. Repeated fetch failures coincided with the fourth window expiring without a submission. The expected three-success assertion failed. [Cleanup](https://stellar.expert/explorer/testnet/tx/2c5f78759057d6d8a666f93277145afe347fb95af7f51315237e2cb78d35840b) succeeded. Horizon showed 96 of the original 100 test USDC remaining and no pre-authorized signers.

The API now limits each direct Horizon path and transaction lookup to 6.5 seconds. An offline test checks that a timed-out quote leaves the purchase pending without spending. A sustained outage can still cause a window to expire. The worker must never extend the signed window or execute a missed purchase retroactively.
