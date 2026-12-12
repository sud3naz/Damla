# Optional Telegram alerts on Stellar testnet

Use a dedicated Telegram bot with a single API process and no competing webhook or polling client. Set DAMLA_TELEGRAM_TOKEN and DAMLA_TELEGRAM_BOT (username without @) in the private API service environment. Keep the token out of the repository, client bundle, request logs and screenshots. Without both settings the integration stays disabled. The test suite never uses a real bot.

1. Connect a standard Freighter account on testnet and open My Plans → Telegram alerts. Confirm the linked bot matches the configured username.
2. Send /start in a private chat with the bot. Enter the five-minute code on damla.website. Do not share this code. A restart invalidates pending codes.
3. Check the chat ID, wallet, network and intent in the Freighter message. Sign the off-chain message within three minutes. The server checks [SEP-53](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md) and confirms the master key meets the testnet account’s high threshold. No transaction, private key or spending authorization is needed for alerts.
4. Check a new testnet purchase against the receipt and Stellar Expert link in the chat. Test a skipped window, insufficient available USDC and plan completion. Test a basket with both receipt amounts. Capture redacted screenshots for delivery evidence.
5. Use Disable in the connected wallet or send /stop in the private chat. Confirm later purchases do not generate messages. Linking again replaces the previous wallet/chat association. A message already in flight can still arrive.

## Delivery and privacy

The separate worker polls the [Telegram Bot API](https://core.telegram.org/bots/api#getupdates) and observes finalized testnet plans. New subscriptions suppress pre-existing outcomes. A SQLite queue records event keys, attempt counts and retry times. Normal repeated checks and worker restarts suppress duplicates. Temporary failures use exponential backoff and respect Telegram retry delays for the affected job, with up to eight attempts. Permanent 400/403 failures stop that job. A lost response after Telegram accepted a message can still cause a duplicate. A transient insufficient-funds state that clears between checks may not be observed.

The database and protected backups contain private wallet-to-chat associations. Unlinking deletes the active association and its queue. Retained backups follow the database retention policy. Telegram receives the chat ID and event text, including purchase amounts and public transaction links that can reveal the wallet. Users can delete their chat history in Telegram. Restrict access to the database and remove stale backups before restoring a deployment. Never use multiple polling workers for the same bot and database.

Run `node --test tests/telegram.test.mjs` for offline tests using real Ed25519 proofs with simulated Horizon and Telegram responses. Live Freighter and Telegram delivery require a configured bot, a consenting tester and the manual checks above.
