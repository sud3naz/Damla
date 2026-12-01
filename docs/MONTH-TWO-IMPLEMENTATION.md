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
- `month-two-asset-preview.jpg`: local UI, real testnet quote, disconnected wallet.
- `month-two-plans-screen.jpg`: local disconnected My Plans screen.
- `month-two-asset-mobile.jpg` and `month-two-plans-mobile.jpg`: local 320 px
  mobile checks, with network selection visible and no horizontal page overflow.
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
- Public API HTTPS and VPS SSH timed out during release preflight on
  1 December 2026. The frontend remains reachable, but the new `/plans.html`
  route is not deployed. Server reachability must be restored before rollout.
- [ ] Deploy API and static frontend together in compatibility-safe order, verify
  public routes and the connected-wallet flow, then collect final release images.
- [ ] Publish the final source and evidence to the existing GitHub repository.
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
