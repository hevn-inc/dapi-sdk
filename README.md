# @hevn/dapi-sdk

Node.js SDK for the HEVN API (`/api/v1`). It authenticates with an API key, acts for your own account, a team
account or a client of yours, and signs payouts and swaps with an optional signing key. Before anything is signed,
the SDK checks that what HEVN asks you to sign is the payment you asked for.

Requires Node ≥ 22.18. Node runs the TypeScript sources directly, so there is no build step. The one runtime
dependency is `@noble/hashes`, for keccak-256.

```bash
npm install github:hevn-inc/dapi-sdk
```

## Quickstart

Create an API key in the HEVN app under **Settings → Agent Controls → API keys**
([sandbox.gethevn.com](https://sandbox.gethevn.com) for the sandbox, [app.gethevn.com](https://app.gethevn.com) for
production), then:

```ts
import { Hevn } from '@hevn/dapi-sdk';

const hevn = new Hevn({ environment: 'sandbox' }); // apiKey defaults to HEVN_API_KEY

const me = await hevn.own.profile();
const { accounts, wallets } = await hevn.own.balance(); // GET /user/accounts?include=wallets
const { transactions } = await hevn.own.transactions.list({ limit: 20, offset: 0 });
```

Every call sends `Authorization: Bearer <key>`. Pass `apiKey` (a string or `ApiKey.from(…)`) to use another key.
The key never shows up in logs: `String(ApiKey.fromEnv())` is redacted.

### Acting for another account

A key can act for a team account it lists, or for a client of your partner account. `X-Hevn-Account` names it:

```ts
const team = new Hevn({ account: '7d3c…-uuid' }); // every call of this client carries X-Hevn-Account
const client = hevn.clients.client('cl_7YQ2Kf3mN8'); // one client, next to your own account
const other = hevn.account('7d3c…-uuid'); // the same for an account UUID
```

Without `account`, the key acts for your own account when it lists it, else for the one account it lists.

### Signing key

Money leaves an account only with a signing key signature or an approved transfer request. A signing key is a
P-256 key pair you generate in the app under **Settings → Agent Controls → Signing keys**; HEVN keeps only the public
key. It signs payouts and swaps of your own account, and nothing else.

```ts
import { Hevn, SigningKey } from '@hevn/dapi-sdk';

const hevn = new Hevn({ signingKey: SigningKey.fromEnv() }); // HEVN_SIGNING_KEY_PEM: the PEM, or a path to it
const { receipt } = await hevn.own.payouts.send({ contactId: 'ct_3K9…', amount: 25 });
```

The signing key is optional. Without it everything but signing works: `payouts.send` books the payout, then refuses
with `authorization_kind` and the booked `quoteId` in `details`. The payment can then go through a person instead:
`own.approvals.request({ quoteId })` files a transfer request that someone approves in the app.
`SigningKey.generate()` makes a key for tests; `SigningKey.fromEnvIfSet()` returns `undefined` when the variable is
unset.

## Entry points

|                 | Your own account                                                      | HEVN Connect                                              | Clients and other accounts                        |
| --------------- | --------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------- |
| Handle          | `hevn.own`                                                            | `hevn.connect.client('cl_…')`                             | `hevn.clients.client('cl_…')`, `hevn.account(id)` |
| Who signs       | Your signing key, or a person through a transfer request              | The holder, in the HEVN window                            | Nobody through the SDK                            |
| A payout        | `payouts.send(…)`: quote, submit, verify, sign, settle                | `payouts.book(…)`, then `payouts.signSession(quoteId, …)` | `payouts.book(…)`, or `payouts.fromWallet(…)`     |
| Swaps and moves | `swaps.send(…)`, moves between your main wallet and sub accounts      | `swaps.quote(…)` only                                     | none                                              |
| Accounts        | `accounts.open(…)` sub accounts, `accounts.register(…)` external ones | `accounts.list()`, `accounts.register(…)`                 | `accounts.list()`, `accounts.register(…)`         |

Only `hevn.own` can sign, so `payouts.send`, `swaps.send` and `accounts.open` exist there only: on another handle they
are a compile error, not a `403` at run time. Every handle has the members listed in
[What every account takes](#what-every-account-takes).

`hevn.clients` lists and creates the clients of your partner account (`list`, `all`, `get`, `create`); `hevn.catalog`
reads the public chain catalog and exchange rates.

## HEVN Connect

Your customer links a HEVN account in a HEVN-hosted window and approves each payout there. The wallet belongs to
its holder: you read and configure the client and book its payouts, and you never sign for it.

```ts
// 1. Your server starts the window; the browser runs `session` (below) and returns a one-time code.
const session = await hevn.connect.session({ action: 'link', redirectUri: 'https://your.site/hevn/callback' });
const linked = await hevn.connect.link(code); // POST /partner/clients/link → { id: 'cl_…', status, … }

// 2. From then on the client is addressed by its id, kept in your own signed session.
const client = hevn.connect.client(linked.id);
await client.banks.open({ product: 'eu' });

// 3. Book a payout and let the holder approve it.
const { quote } = await client.payouts.book({ contactId: 'ct_3K9…', amount: 500 });
const signing = await client.payouts.signSession(quote.quoteId, 'https://your.site/hevn/callback');
// the holder approves at signing.url; then read client.payouts.status(quote.quoteId)
```

`payouts.book` refuses a payout an external account funds (use `payouts.fromWallet`). An individual verifies their
identity in a `verify` session: `hevn.connect.session({ action: 'verify', clientId, redirectUri })`.

### The window, in the browser

`@hevn/dapi-sdk/browser` runs on your site. Only your server can start the window: it asks HEVN for a short-lived
session, and the browser runs what it gets back.

```ts
import { HevnConnect } from '@hevn/dapi-sdk/browser';

button.onclick = async () => {
  const window = HevnConnect.open({ environment: 'sandbox' }); // before any await, or the popup is blocked
  const session = await (await fetch('/api/hevn/session', { method: 'POST' })).json(); // { url, state, expiresAt }
  const { code } = await window.link(session, { email: emailInput.value });
  await fetch('/api/hevn/link', { method: 'POST', body: JSON.stringify({ code }) });
};
```

- `link`, `sign` and `verify` take the session object or its `url`. With the object, the window stops waiting at the
  session's `expiresAt`.
- `sign` resolves `{ status, payoutId, quoteId, reference }`. The window answers the `po_…` payout id; `quoteId` is the
  same id without `po_`, for `payouts.status(quoteId)`.
- The `redirectUri` page calls `HevnConnect.complete()` once. It hands the result back over a `BroadcastChannel`
  and closes the window; only a result carrying the session's `state` settles the call.
- Pass `email` when your own UI already asks for it: the window sends a one-time code to that address.
- A refusal rejects with `HevnConnectError` and its `code`. The window answers `access_denied`, `already_registered`,
  `already_linked`, `account_mismatch`, `not_found`, `unsupported`, `expired`, `invalid_request` or `failed`. The SDK
  adds `invalid_session`, `popup_blocked`, `timeout` and `aborted`.

`demo-app/` is this integration as a small Next.js site.

## Your own account

```ts
const hevn = new Hevn({ signingKey: SigningKey.fromEnv() });

// Pay a saved contact from the main wallet.
await hevn.own.payouts.send({ contactId: 'ct_vault', amount: 25 }, { debit: { amount: '25' } });

// Open a sub account per customer, fund it from the main wallet, pay from it.
const sub = await hevn.own.accounts.open({ label: 'customer-1042', asset: 'USDC' });
await hevn.own.swaps.send({ from: 'hevn', to: sub.id, amount: 100 });
await hevn.own.payouts.send({ contactId: 'ct_ardenne', amount: 40, sourceAccount: sub.id, bankAccountId: 'bnk_…' });
```

- `payouts.send(input, expect?, options?)` quotes, submits, checks, signs and reads the status until it is final or
  `options.deadlineMs` (default 180 s) passes. It returns `{ quote, submission, receipt }`. A payout an external
  account funds returns its checked `funding` instead, and signs nothing.
- `payouts.book` and `payouts.fund` split the same flow, so a retry can sign the quote it already booked.
  `swaps.book` and `swaps.fund` do the same for swaps and moves.
- `swaps.send({ from, to, fromToken?, toToken?, amount })` swaps tokens of the main wallet, or moves money between
  the main wallet (`'hevn'`) and sub accounts. A move is checked as an exact debit between the two addresses the SDK
  reads itself.
- Under dual approval, sign a payout a person approved with `options.proposalId`. A payout the account files for
  approval instead returns `receipt.status: 'proposed'` and signs nothing.
- `payouts.quote` prices a payout to a contact before anything is submitted, and `payouts.capabilities(contactId)` lists
  the routes a contact can be paid by.

### The bank account of a payout

A payout to a bank contact goes through a bank account of the account that pays. Take `sourceAccount` and
`bankAccountId` from the same option, as [`bank-payout.ts`](examples/own-account/bank-payout.ts) does:

```ts
const { options } = await hevn.own.payouts.capabilities('ct_3K9…', { amount: 250 });
const option = options.find((candidate) => candidate.available && candidate.bankAccountId);
if (!option?.bankAccountId || !option.sourceAccounts?.length) throw new Error('No route to this contact yet');
await hevn.own.payouts.send({
  contactId: 'ct_3K9…',
  amount: 250, // in the currency of the account that pays
  sourceAccount: option.sourceAccounts[0],
  bankAccountId: option.bankAccountId,
});
```

`sourceAccount` defaults to `USDC`, while a new US bank account usually belongs to `RD` and a new European one to
`EURC`. With several options, pick the one whose `sourceAccounts` names the account that holds the money. If none does,
move the money first with `swaps.send({ fromToken: 'USDC', toToken: 'EURC', amount })`.

`payouts.quote`, and so `book` and `send`, refuse a payout that breaks the rule. Handle the refusal by `error.code`:

| Refusal                        | When                                                                               | `details`                                                          |
| ------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `409 payout_bank_mismatch`     | The bank account belongs to another account                                        | `sourceAccount`, `ownerAccount`, `ownerAccountId`, `bankAccountId` |
| `409 payout_currency_mismatch` | The bank account of an external account does not hold the payout currency          | `bankCurrency`, `payoutCurrency`, `bankAccountId`                  |
| `400 funding_mode_unsupported` | `fundingMode: 'deposit'`. Leave the field out: payouts are funded from the balance |                                                                    |

`ownerAccount` is `USDC`, `EURC`, `RD`, `FDIC_USD` or `FDIC_EUR`. For a bank account of a sub or external account it is
`null`, and `ownerAccountId` holds the id. A payout from an `FDIC_USD` or `FDIC_EUR` balance is quoted with
`sourceAccount: 'USDC'` and the bank account that holds the balance.

## What every account takes

The same calls on `hevn.own`, `hevn.connect.client(…)`, `hevn.clients.client(…)` and `hevn.account(…)`:

| Member         | Calls                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| account        | `profile()`, `update(body)`, `balance()`                                                                 |
| `kyb`          | `read()`, `update(patch)`, `upload(document)`, `submit()`, `applications()`, `document(id)`, …           |
| `kyc`          | `read()`, `start()`                                                                                      |
| `contacts`     | `create`, `list({ limit, offset })`, `all()`, `get`, `update`, `remove`, `validate`, `capabilities`      |
| `banks`        | `list()`, `open({ product, accountId? })`, `products()`, `requests()`, `depositRate(rail)`               |
| `payins`       | `capabilities`, `quote`, `submit`, `status`, `cancel`, `pending`                                         |
| `payouts`      | `capabilities`, `quote`, `submit`, `status`, `funding`, `cancel`, `book`, `fromWallet`                   |
| `transactions` | `list({ limit, offset, accountId? })`, `get`, `status(quoteId)`, `update`, `sync`, `export(query, file)` |
| `accounts`     | `list()`, `get(id)`, `register({ chain, address, label? })`, `archive(id)`                               |
| `approvals`    | `request({ quoteId })`, `list`, `get`, `cancel`: transfer requests a person approves                     |
| `invoices`     | `list`, `create`, `get`, `update`, `shareLinks`, `pdfLink`, `proposePayment`                             |
| `escrow`       | `create(draft)`, `list`, `get`, `config`, `actions`, `action`, `sync`; actions are signed in the app     |
| `sandbox`      | `treasury`, `deposit`, `faucet`, `completePayin`, `kybStatus`, `payoutStatus`                            |

Lists use the API's own paging: a cursor for `/partner/clients` and `/escrow` (`clients.all()` walks it), an offset for
`/transactions`, `/proposals` and `/user/contacts` (`contacts.all()` walks it), the whole list for `/user/accounts`,
`/banks` and `/invoices`.

## Errors, retries and idempotency

Every non-2xx answer throws `HevnApiError` with `status`, `code`, `message`, `details`, `requestId` (from
`x-request-id` or `details.requestId`), `fields` (the `details.fields` of a `422 validation_failed`) and `retryable`.

- `429 rate_limited` is retried on any call, after `Retry-After`.
- A `Retry-After` longer than 60 seconds is not waited for: the call throws at once, with the wait in seconds in
  `details.retryAfter`. For example `429 new_people_limited`, a daily limit. `retryable` stays true for `rate_limited`,
  so wait that long before you repeat the call.
- `502`, `503`, `504 provider_unavailable` and `425 not_ready` are retried only where a repeat is safe: reads, and
  writes that carry an `Idempotency-Key`.
- `maxRetries` (default 5) bounds both.

`Idempotency-Key` goes where the API takes one: `clients.create`, `connect.link`, `approvals.request`,
`invoices.proposePayment` and `kyb.update` take `{ idempotencyKey }`; `sandbox.deposit` and `sandbox.faucet` always send one and make a UUID when
you pass none. Payout and signing submits take none: the API refuses to pay one quote twice (`payment_already_sent`),
and `payouts.send` reads the status when it sees that.

## What is verified before anything is signed

`POST /signing/payload` answers the bytes to sign and what they stand for. The SDK signs only after these checks;
any failure throws `IntentRefused` with a `code` and nothing is submitted.

The approval (every signature):

- The payload decodes to canonical JSON of a version 1 `POST` to the Privy wallet RPC of the environment's Privy app,
  asking for `secp256k1_sign` of one hash. Unknown signed headers are refused.
- Its `privy-request-expiry` is not later than the `requestExpiry` the SDK sent, equals `expiresAt` within a second,
  has not passed and is at most 5 minutes away.

A debit (`executionContract.mode` `deposit_address`):

- The answer carries a user operation and no message, text, kernel operation or signer update.
- The SDK recomputes the ERC-4337 v0.6 hash of the operation on the environment's chain and entry point, and signs
  only that hash, which must equal the `userOperationHash` HEVN sent.
- The operation is sent by the source wallet (the main wallet, or the sub account's own address), deploys it only
  through the smart wallet factory, and makes exactly one call: an ERC-20 `transfer` with no ETH value, of the source
  token, to the deposit address, of the expected amount.
- The deposit address is the same in the submit answer, in `recipient` and in the operation, and equals
  `expect.debit.address` when given. A move pays the address the SDK read for the destination account.
- The amount is `expect.debit.amount`, or the quote's `fromAmount` when none is given. When the input names an
  `amount`, `book` and `send` first refuse a quote whose `fromAmount` differs from it (`quote_mismatch`). A quote
  priced by `amountTo` has no such bound: pin `expect.quote.fromAmount` or `expect.debit.amount` for it.

A signed order (`message_signature`, main wallet only):

- The digest to sign equals the typed-data digest of the submitted quote, wrapped as the Coinbase Smart Wallet
  replay-safe hash for your main wallet. A raw digest, a co-owner signature or an order that first grants an
  allowance is refused.

The quote and the funding:

- The quote matches `expect.quote`: currencies, amounts, a minimum received and a fee ceiling. A move must convert
  nothing and charge nothing.
- A payout an external account funds is returned only when its `walletFunding` names a chain HEVN uses, the token
  contract of that chain, `expect.transfer.from` as the sender, and the expected amount.
- `expect.allow` limits the kinds of signature a payment accepts: `['debit']` refuses a signed order.

Not checked, and so refused: a quote executed by `transaction` mode or by an order that needs an allowance first,
and a co-owner operation (`unsupported_mode`). The EIP-712 digest is compared with the one HEVN sent, not recomputed
from the typed data. That a deposit address belongs to the payee is HEVN's word.

## Migrating from 0.1

| 0.1                                                   | 0.2                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `/dapi/v1`, developer-key login (challenge, token)    | `/api/v1`, API key as `Authorization: Bearer`                                         |
| `new Hevn({ key, email })`, `hevn.login()`            | `new Hevn({ apiKey?, signingKey?, account? })`, no login                              |
| `DeveloperKey`, `HEVN_KEY_PEM`, `HEVN_EMAIL`          | `SigningKey`, `HEVN_SIGNING_KEY_PEM`; `ApiKey`, `HEVN_API_KEY`; `HEVN_ACCOUNT`        |
| `hevn.externalWallets`, `ExternalWalletClient`        | Removed by the API. External accounts stay: `accounts.register`, `payouts.fromWallet` |
| `IntegratorAccount`                                   | `OwnAccount` (`hevn.own`)                                                             |
| `payouts.create`, `payouts.get`, `payouts.confirm`    | `payouts.quote` + `payouts.submit`, `payouts.status`, signing through `/signing/*`    |
| `payouts.preview(rail, amount)`                       | `payouts.quote({ contactId, amount, bankAccountId })`                                 |
| `payouts.book(…, { idempotencyKey })` → `Payout`      | `payouts.book(input)` → `{ quote, submission }`                                       |
| `connect.session({ action: 'sign', payoutId })`       | `payouts.signSession(quoteId, redirectUri)`; `payoutId` is the bare quote id          |
| `swaps.preview`, `swaps.get`                          | `swaps.quote`, `swaps.status`                                                         |
| `confirmUntilSettled`, `reopenAttempts`               | `Signing.run`: prepares again on a used approval; `attempts`, `deadlineMs`            |
| `authorization: 'debit' \| 'intent' \| 'wallet' \| …` | `executionContract.mode` of the submit answer; `Expectation.allow`                    |
| `bankId`, string amounts in inputs                    | `bankAccountId`, numbers in quote inputs                                              |
| `acc_…` account ids                                   | account UUIDs                                                                         |
| `kyb.submit(document)`, `kyb.complete()`              | `kyb.update(patch)`, `kyb.submit()`                                                   |
| `documents.upload`, `documents.content`               | `kyb.upload({ entityId, slot, base64 })`; content upload removed by the API           |
| `banks.get(product)`, `banks.rate(product)`           | `banks.list()`, `banks.depositRate(rail)`                                             |
| `payins.create`, `payins.instructions`, `payins.get`  | `payins.quote`, `payins.submit`, `payins.status`                                      |
| `transactions.summary`, escrow actions                | Removed by the API; `escrow.create` opens a draft, the app signs its actions          |
| `transactions.list` → `{ items, nextCursor }`         | `{ transactions, total }`, offset paging                                              |
| `payouts.estimate` (0.2 before the API removed it)    | `payouts.quote({ contactId, amount, bankAccountId })`                                 |
| refusal codes `challenge_mismatch`, `escrow_mismatch` | gone; `unsupported_mode` is new                                                       |
| `HevnApiError` (`status`, `code`, `details`)          | adds `requestId`, `fields`, `retryable`                                               |

## Environment

| Variable               | Meaning                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `HEVN_API_KEY`         | The API key. Required unless you pass `apiKey`                                      |
| `HEVN_SIGNING_KEY_PEM` | The signing key: the PEM itself or a path to its file. Only to sign                 |
| `HEVN_ACCOUNT`         | The examples and the terminal app send it as `X-Hevn-Account`                       |
| `HEVN_ENV`             | `sandbox` (default) or `production`                                                 |
| `HEVN_API_URL`         | Another deployment, ending in `/api/v1`, for example `http://localhost:8010/api/v1` |
| `HEVN_PRIVY_APP_ID`    | The Privy app of that deployment, for the environment check of every approval       |

The defaults are `https://sandbox-api.hevn.finance/api/v1` and `https://api.hevn.finance/api/v1`.

## Layout

| File                 | Contents                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `src/client.ts`      | `Hevn` and its handles `own`, `connect`, `clients`, `account(id)`; payouts, swaps, signing and the rest |
| `src/key.ts`         | `ApiKey`; `SigningKey`: load, generate, sign as DER base64. `PublicKeys`, `Signatures`                  |
| `src/payload.ts`     | `AuthorizationPayload.decode`, `IntentRefused`                                                          |
| `src/verify.ts`      | `IntentVerifier`: approval, debit, signed order, wallet funding, sub account, move, quote               |
| `src/operation.ts`   | `UserOperation`: v0.6 hash, `executeBatch` and `transfer` codecs, the debit check. `Abi`                |
| `src/http.ts`        | `Http`: bearer key, `X-Hevn-Account`, `Idempotency-Key`, retries. `HevnApiError`, `pollUntil`           |
| `src/intents.ts`     | Wire types of `/api/v1`, and the `Expectation` types                                                    |
| `src/environment.ts` | `sandbox` / `production`: base URL, chain, Privy app, entry point, factory, token contracts             |
| `src/browser.ts`     | `HevnConnect`: the HEVN window for linking an account, approving its payouts and verifying its holder   |

## Examples

Each example is a short script for one job. `<own|cl_…>` is your own account, a client id or an account UUID.

| Example                                                                   | What it does                                                                           |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **`examples/common/`**                                                    | Any account                                                                            |
| `me.ts`                                                                   | Reads the account, its balances and whether a signing key is loaded                    |
| `onboard.ts <own\|cl_…> [paper.pdf]`                                      | Writes the KYB draft, uploads the required papers, submits, and approves it (sandbox)  |
| `virtual-account.ts <own\|cl_…> [product]`                                | Requests a virtual account and prints what it waits on or its details                  |
| `payin.ts <own\|cl_…> [amount] [currency] [rail]`                         | Quotes a deposit, prints the payer's instructions and settles it (sandbox)             |
| `sandbox-wire.ts <own\|cl_…> [amount]`                                    | An incoming wire to the virtual account, played by the sandbox                         |
| `ledger.ts <own\|cl_…> [out dir]`                                         | Walks the transactions with offsets, totals them and exports a CSV                     |
| **`examples/connect/`**                                                   | HEVN Connect                                                                           |
| `link.ts <redirectUri> [code]`                                            | Starts a `link` session; with the code, links the client and reads its balance         |
| `payout.ts <cl_…> <contactId> <amount> <redirectUri>`                     | Books a payout, opens the `sign` session for it and reads its status                   |
| **`examples/clients/`**                                                   | Partner clients                                                                        |
| `create.ts <legal name> <email> [business\|personal]`                     | Creates a client with an `Idempotency-Key` and waits until it is ready                 |
| **`examples/external-accounts/`**                                         | Addresses an account holds outside HEVN                                                |
| `account.ts <own\|cl_…> <address> [chain] [label] [keep\|archive]`        | Registers an address, lists the accounts and optionally archives it                    |
| `bank.ts <own\|cl_…> <accountId> [product]`                               | Requests a virtual account that delivers to the external account                       |
| `payin.ts <own\|cl_…> <accountId> [amount] [chain] [currency] [refundTo]` | Quotes an on-chain payin delivered to the external account                             |
| `payout.ts <own\|cl_…> <accountId> <contactId> <amount> [bankAccountId]`  | Books a payout the external account funds and prints the checked transfer              |
| **`examples/sub-accounts/`**                                              | Sub accounts of your own account                                                       |
| `open.ts <label> [label …]`                                               | Opens one sub account per label and lists them                                         |
| `bank.ts <label> [product]`                                               | Opens a sub account and requests a virtual account on it                               |
| `move.ts <accountId> <amount> [accountId]`                                | Moves money from a sub account to the main wallet and back, and to another sub account |
| `payout.ts <accountId> <contactId> <amount> [bankAccountId\|0xrecipient]` | Pays a contact from a sub account, checking the operation before signing               |
| `rd.ts <label> [amount]`                                                  | Opens an RD sub account and moves RD into it (production: the sandbox issues no RD)    |
| **`examples/own-account/`**                                               | Your main wallet, signed with the signing key                                          |
| `payout.ts <contactId> <amount> [0xrecipient]`                            | Pays a contact, checking the debit before signing                                      |
| `sandbox-transfer.ts <0xaddress> [amount]`                                | Tops the wallet up from the faucet, then pays an address on Base                       |
| `bank-payout.ts [amount] [settled\|refunded\|failed]`                     | Saves a SEPA beneficiary, pays it from the bank's own account, settles it (sandbox)    |
| `payroll.ts <run-id> [amount]`                                            | Pays two contractors; driving the same run again never pays twice                      |
| `swap.ts [from] [to] [amount]`                                            | Quotes and books a swap between tokens of the main wallet                              |
| `approval.ts <contactId> <amount>`                                        | Files a payout as a transfer request for a person to approve, signing nothing          |

```bash
export HEVN_API_KEY=hk_… HEVN_SIGNING_KEY_PEM=./hevn-sandbox.pem   # HEVN_ENV=production for prod
node examples/common/me.ts
node examples/sub-accounts/open.ts customer-1042
```

An example exits with 2 when the SDK refused to sign and 3 when HEVN answered an error.

## Terminal app

[`cli/`](cli/README.md) is a full-screen terminal app for your own account, built on this SDK, with a signing prompt
in front of every payment. `cd cli && npm install && npm start` runs it with the same variables; `npm run preview`
shows it on demo data without a key.

## Tests

```bash
npm test             # unit tests: nothing leaves the machine
npm run typecheck
npm run format:check
```

The payload, hash and replay-safe vectors in `_tests/vectors/signing-payloads.json` are made by HEVN's own server code:
`_tests/vectors/generate.py` runs inside a backend checkout and prints them. A change on either side shows up as a
failing test.

```bash
cd <backend checkout> && PYTHONPATH=. CONFIG_PLAIN_FILE=config.ci.yaml .venv/bin/python \
  <sdk>/_tests/vectors/generate.py > <sdk>/_tests/vectors/signing-payloads.json
```

### End to end, against the sandbox

The e2e suites call the live sandbox and move testnet money. They read `HEVN_API_KEY` and `HEVN_SIGNING_KEY_PEM` from
the environment or `./.env`, and skip as a whole without them.

| Command                              | Suite                                                                                           |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `npm run test:e2e:own-account`       | Runs `examples/own-account/` and checks the money afterwards                                    |
| `npm run test:e2e:sub-accounts`      | Opens two sub accounts (`E2E_SUB_LABEL`), funds, moves, pays from one and sweeps them back      |
| `npm run test:e2e:external-accounts` | Registers a throwaway wallet, books a payout it funds and sends the transfer (`E2E_FUNDER_KEY`) |
| `npm run test:e2e`                   | All three, one after another                                                                    |

`E2E_FUNDER_KEY` is the hex key of a Base Sepolia address holding ETH for gas; without it the suite skips the step
that sends. `E2E_BASE_RPC_URL` picks the RPC (default `https://sepolia.base.org`). `viem` is a devDependency of these
tests only: nothing under `src/` imports it.

## Documentation

| Topic                                    | Link                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview and base URLs                   | [developers/overview](https://github.com/hevn-inc/docs/blob/main/developers/overview.mdx)                                                                                                                                                                                                                                          |
| API keys and `X-Hevn-Account`            | [developers/authentication](https://github.com/hevn-inc/docs/blob/main/developers/authentication.mdx)                                                                                                                                                                                                                              |
| Signing keys and `/signing/*`            | [developers/signing](https://github.com/hevn-inc/docs/blob/main/developers/signing.mdx)                                                                                                                                                                                                                                            |
| Transfer requests and dual approval      | [developers/approvals](https://github.com/hevn-inc/docs/blob/main/developers/approvals.mdx)                                                                                                                                                                                                                                        |
| Conventions: money, idempotency, paging  | [developers/conventions](https://github.com/hevn-inc/docs/blob/main/developers/conventions.mdx)                                                                                                                                                                                                                                    |
| HEVN Connect                             | [connect/overview](https://github.com/hevn-inc/docs/blob/main/connect/overview.mdx), [sign-in-with-hevn](https://github.com/hevn-inc/docs/blob/main/connect/sign-in-with-hevn.mdx)                                                                                                                                                 |
| Sub accounts                             | [sub-accounts/overview](https://github.com/hevn-inc/docs/blob/main/sub-accounts/overview.mdx)                                                                                                                                                                                                                                      |
| Payouts, swaps, payins, virtual accounts | [payouts](https://github.com/hevn-inc/docs/blob/main/developers/payouts.mdx), [swaps](https://github.com/hevn-inc/docs/blob/main/developers/swaps.mdx), [payins](https://github.com/hevn-inc/docs/blob/main/developers/payins.mdx), [virtual-accounts](https://github.com/hevn-inc/docs/blob/main/developers/virtual-accounts.mdx) |
| Sandbox                                  | [developers/sandbox](https://github.com/hevn-inc/docs/blob/main/developers/sandbox.mdx)                                                                                                                                                                                                                                            |
