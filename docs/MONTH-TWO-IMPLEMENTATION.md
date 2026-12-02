# Month-two implementation checklist

Scope checked on 1 December 2026 against the approved
[second-month SOW](https://docs.google.com/document/d/17aELdr3o9qZn2p-zeHJkYIsy3rIgPzFs3jc2Yf2g5uA/edit).
The source document was read only. This file tracks engineering work, not a
revision to the grant agreement or a declaration that every delivery is complete.

## Deliverable 1 — USDC to a selected eligible asset

- [x] Select native XLM or enter a classic Stellar asset as `CODE:ISSUER`.
- [x] Keep the source asset pinned to the configured network's USDC.
- [x] Build and store the exact destination and intermediate path in every XDR.
- [x] Independently verify destination, path, amounts, hashes, preconditions and
  channel signatures in the browser before requesting the single setup signature.
- [x] Query pinned Horizon directly for the identical route before approval;
  use its best market quote as the independent floor baseline and independently
  verify the wallet's required signer weight.
- [x] Use the selected asset and fixed route in the automatic trigger.
- [x] Record generic received amounts without labelling non-XLM receipts as XLM.
- [x] Complete a four-purchase USDC→DMLA testnet run, automatic cleanup and
  wallet-list reconciliation: [transaction evidence](PROOF-asset-testnet.md).
- [ ] Verify a fresh non-XLM plan through a real Freighter extension session and
  capture the short screen recording required by the SOW.

## Deliverable 2 — My Plans

- [x] Dedicated `plans.html` route and navigation from existing pages.
- [x] Paginated server discovery of finalized plans by connected wallet and
  selected network; unapproved third-party drafts are excluded.
- [x] Show plan state, next purchase/check time, completed/skipped/failed counts,
  per-purchase reasons and network-correct explorer links.
- [x] Refresh displayed plans and reject delayed responses from a previous wallet.
- [x] Keep signed XDRs, channel secrets and cancellation/export capabilities out
  of read-only responses. Stop/export still require the creating browser's token.
- [ ] Capture the connected-wallet view against the released API with real plan
  history; the local screenshot currently shows the disconnected state.

## Deliverable 3 — Identity and purchase conditions

- [x] Show code and complete issuer, estimated received amount and purchase path.
- [x] Block ambiguous names, bare issuer addresses and unsupported standalone
  contract addresses with an identity explanation.
- [x] Check issuer existence on the selected network.
- [x] Check destination trustline, authorization and receiving capacity including
  buying liabilities. Recheck before each automatic purchase.
- [x] Reject missing liquidity and invalid inputs before funding a channel.
- [x] Retain five-language interface coverage and stale-quote invalidation.
- [x] Add regression tests for asset substitution, route substitution, missing
  liquidity, frozen/full trustlines and wallet-list capability isolation.

## Evidence and release

- `npm test`: 74 passing backend, independent verification, API and frontend
  behavior tests on 1 December 2026.
- `npm run proof:asset`: four scheduled non-XLM purchases on real Stellar testnet;
  writes `PROOF-asset-testnet.md` only on full success. The wallet signature is
  simulated with a throwaway test key; this is not a Freighter UI recording.
- `DAMLA_PROOF_API=https://api.damla.website npm run proof:asset`: separate
  four-purchase test through the deployed HTTPS API and persistent scheduler;
  all purchases and cleanup succeeded, zero pre-authorized signers remain.
  [Public API proof](PROOF-api-asset-testnet.md) and
  [live plan history](https://damla.website/plan.html?id=be19743e0717820108310ca4b1f910fa).
- `month-two-asset-preview.jpg`: local UI, real testnet quote, disconnected wallet.
- `month-two-plans-screen.jpg`: local disconnected My Plans screen.
- `month-two-asset-mobile.jpg` and `month-two-plans-mobile.jpg`: local 320 px
  mobile checks, with network selection visible and no horizontal page overflow.
- `month-two-live-plan.jpg`: production-domain view of the deployed API's
  completed four-purchase testnet plan, with actual receipt amounts and explorer links.
- Independent reviews used GPT-6.2 Astra (security), GPT-6.2 Sol (product),
  GPT-6.1 Terra (release preflight) and the user's Gemini Neon subscription.
  Review suggestions were checked against the code before changes were made.
  Added regressions cover wallet changes before signing, coalesced authorization
  recovery, cancellation reconciliation, cleanup retry and purchase-window edges.
- The Codex Security diff-scan service rejected worktree setup before returning
  a scan ID. The code reviews and tests above are available; there is no completed
  formal Codex Security scan report for this release.
- Node dependency lock refreshed to `follow-redirects@1.16.3` and
  `smol-toml@1.9.1`; `npm audit --omit=dev` reports zero installed Node alerts.
  The unchanged official browser SDK has a separate, currently unreachable TOML
  parser advisory documented in [SECURITY.md](../SECURITY.md).
- Release packaging procedure: [deployment runbook](../deployment/RELEASE-month-two.md).
- Public API HTTPS and VPS SSH timed out during the initial release preflight on
  1 December 2026; the new `/plans.html` route had not yet been deployed then.
- The initial connectivity blocker was resolved using the user's replacement
  YorkHost server `82.41.119.148`. A fresh testnet API is live at
  `https://api.damla.website`; the existing `damla.website` project now serves the
  new pages. This is a new empty database, not recovery of old production plans.
- [x] Deploy API first and the static frontend second; verify HTTPS, public
  routes, production CORS, exact JS asset hashes, quote checks and live plan history.
- [x] Pass all 74 tests on the server's Node.js 24.23.0 / Debian 13 runtime;
  verify a consistent SQLite backup and the backup/watch timers.
- [ ] Complete the real Freighter connected-wallet flow and required recording.
- [x] Publish a source/evidence review candidate in the existing repository:
  [draft PR #2](https://github.com/sud3naz/Damla/pull/2). Final real-wallet
  acceptance and merging remain pending.
- [ ] Conduct the separately planned interviews/usability tests with ten real
  people across DeFi and traditional finance users and document their feedback.

The implementation currently supports classic DEX assets with a viable USDC
route. An arbitrary Soroban contract cannot be assumed to be such an asset.
Future liquidity, issuer authorization, balances and trustline capacity can
change after signing; the trigger waits and ultimately records a skipped or
failed purchase rather than changing authorized transaction terms.

Payment-asset selection, a mobile application and notifications remain outside
this SOW. Existing mainnet pilot controls are retained; local/testnet success
does not establish a completed mainnet rollout of these changes.

Protocol references:
[strict-send path discovery](https://developers.stellar.org/docs/data/apis/horizon/api-reference/list-strict-send-payment-paths)
and [operation definitions and errors](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations).
