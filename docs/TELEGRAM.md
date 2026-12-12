# Optional Telegram alerts on Stellar testnet

Use a dedicated Telegram bot with a single API process and no competing webhook or polling client. Set DAMLA_TELEGRAM_TOKEN and DAMLA_TELEGRAM_BOT (username without @) in the private API service environment. Keep the token out of the repository, client bundle, request logs and screenshots. Without both settings the integration stays disabled. The test suite never uses a real bot.

1. Connect a standard Freighter account on testnet. Select Connect Telegram after scheduling a plan or in My Plans. The plan prompt can be dismissed. Confirm that the bot username matches the configured bot.
2. Press Start within five minutes in a private Telegram chat, then return to the same Damla tab. Use only links you requested. If a popup is blocked, use Open Telegram. The [Telegram deep link](https://core.telegram.org/bots/features#deep-linking) carries a random single-use token. A separate secret stays in the tab. No wallet address or browser secret is in the URL. A restart or reload requires starting again.
3. Check that the pairing reference shown by the bot matches Freighter. Verify the wallet, testnet and notification intent before signing the off-chain message within three minutes and before the link expires. No manual code entry is needed. The server checks [SEP-53](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md) and confirms that the master key meets the account’s high threshold. No transaction or spending authorization is needed. To switch a chat to a different wallet, first send /stop. A new approved chat replaces the previous chat for that wallet.
4. Check a new testnet purchase against the receipt and Stellar Expert link in the chat. Test a skipped window, insufficient available USDC and plan completion. Test a basket with both receipt amounts. Capture redacted screenshots for delivery evidence.
5. Use Disable in the connected wallet or send /stop in the private chat. Confirm later purchases do not generate messages. Linking again replaces the previous wallet/chat association. A message already in flight can still arrive.

## Delivery and privacy

The separate worker polls the [Telegram Bot API](https://core.telegram.org/bots/api#getupdates) and observes finalized testnet plans. New subscriptions suppress pre-existing outcomes. A SQLite queue records event keys, attempt counts and retry times. Normal repeated checks and worker restarts suppress duplicates. Temporary failures use exponential backoff and respect Telegram retry delays for the affected job, with up to eight attempts. Permanent 400/403 failures stop that job. A lost response after Telegram accepted a message can still cause a duplicate. A transient insufficient-funds state that clears between checks may not be observed.

The browser stores a random status receipt. Only its hash is kept on the server. The receipt cannot authorize changes. Another device without that receipt may offer to reconnect. Reload My Plans to refresh status after /stop. The database and protected backups contain private wallet-to-chat associations. Unlinking deletes the active association and its queue. Retained backups follow the database retention policy. Telegram receives the chat ID and event text, including purchase amounts and public transaction links that can reveal the wallet. Users can delete their chat history in Telegram. Restrict access to the database and remove stale backups before restoring a deployment. Never use multiple polling workers for the same bot and database.

Run `node --test tests/telegram.test.mjs` for offline tests using real Ed25519 proofs with simulated Horizon and Telegram responses. Live Freighter and Telegram delivery require a configured bot, a consenting tester and the manual checks above.

## Delivery check on 13 December 2026 (Istanbul)

A local Damla worker used the real Telegram Bot API and a private conversation with [@DamlaAlertsBot](https://t.me/DamlaAlertsBot). The test used an in-memory database, a temporary SDK signing key and a simulated account lookup. The Telegram client sent the generated start payload. The worker verified the signed challenge and linked the test wallet.

The recipient saw all four DEMO messages. Each queue entry recorded one delivery attempt and no pending retry.

| Event | Observed result |
| --- | --- |
| Insufficient USDC | The bot reported the waiting state. |
| Skipped purchase | The message included the insufficient balance reason. |
| Completed purchase | The test replayed the amounts and [existing Stellar testnet receipt](https://stellar.expert/explorer/testnet/tx/d64ece33319120148bb6681dc8411ea9469f7a153b86ccf87625f9ccc1c34552) for XLM and DMLA. |
| Completed plan | The bot reported completion. |

The recipient then sent /stop. Telegram displayed the confirmation and the worker verified removal of the link. This check demonstrates real message delivery for simulated plan events. It does not cover a live website deployment, a new trade or a Freighter session.
