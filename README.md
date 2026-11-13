# @hevn/dapi-sdk

Node.js SDK for the HEVN API (`/dapi/v1`). It logs in with your developer key and gives you one entry point for each
way your customers' money is held: **HEVN Connect**, **external wallets**, and your own integrator account with its
**sub accounts**. Before anything is signed, the SDK checks that what HEVN asks you to sign is the payment you asked
for.

Requires Node ≥ 22.18. Node runs the TypeScript sources directly, so there is no build step. The one runtime
dependency is `@noble/hashes`, for keccak-256.

```bash
npm install github:hevn-inc/dapi-sdk
```

## Choose an entry point

Both integrations use the same API, the same developer key and the same sandbox. They differ in who holds the
customer's wallet and who approves a payout. Sub accounts are a feature of your own account and work next to either.

|                 | HEVN Connect (recommended)                                         | External wallets                                                    | Your own integrator account                                           |
| --------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Use it when     | You have no wallet infrastructure; HEVN provides wallet and window | Your product already gives each customer a wallet; no HEVN screen   | You pay from your own balance, or keep balances apart in sub accounts |
| Entry point     | `hevn.connect`                                                     | `hevn.externalWallets`                                              | `hevn.own`                                                            |
| A client is     | Linked by its holder in the sign-in window: `connect.link(code)`   | Created by you, a company: `externalWallets.create(…)`              | n/a: this is your own account                                         |
| Handle          | `hevn.connect.client('cl_…')`                                      | `hevn.externalWallets.client('cl_…')`                               | `hevn.own`, no id to pass                                             |
| Money sits on   | The client's main wallet at HEVN                                   | An external account: an address the customer holds                  | Your main wallet and `own.accounts.open(…)` sub accounts              |
| A payout        | `payouts.book(…)` → `authorization: "client"`, the holder signs    | `payouts.book(…)` → `authorization: "wallet"`, the wallet transfers | `payouts.send(…)` → `debit`, co-signed and confirmed here             |
| Swaps and moves | Priced only (`swaps.preview`)                                      | None                                                                | `swaps.send(…)`, moves between sub accounts included                  |
| HEVN enables    | Your integrator account                                            | Client creation, per integrator                                     | Your integrator account                                               |

The handles differ where the API differs. The developer key signs only for your own integrator account and
for no client's wallet, so a co-signed payout, a booked swap and a sub account exist on `hevn.own` only: on a client
handle they are a compile error, not a `403 account_not_controlled` at run time. What every account takes, whoever
signs for it, is on all three: `profile`, `balance`, `kyb`, `documents`, `contacts`, `banks`, `payins`,
`transactions` and `sandbox`. `hevn.clients.client('cl_…')` is a client without its way of paying, for code that
only needs those.

```ts
import { DeveloperKey, Hevn } from '@hevn/dapi-sdk';

const key = DeveloperKey.fromEnv(); // HEVN_KEY_PEM → P-256 PKCS#8 PEM file
const hevn = new Hevn({ key, email: process.env.HEVN_EMAIL!, environment: 'sandbox' });

const { items } = await hevn.clients.list({ limit: 20 }); // every client, linked or created
```

Developer keys are created in the app under **Settings → Partner program → Developer keys**:
[sandbox.gethevn.com](https://sandbox.gethevn.com) for the sandbox, [app.gethevn.com](https://app.gethevn.com)
for production. The session opens on the first call; `hevn.login()` opens it explicitly.

## HEVN Connect

Your customer links a HEVN account in a HEVN-hosted sign-in window and approves each payout there
([docs](https://github.com/hevn-inc/docs/blob/main/connect/overview.mdx)). The wallet belongs to its holder: you read and configure the client, book its
payouts, and never sign for it.

```ts
// 1. Your server starts the window; the browser opens `url` (below) and returns a one-time code.
const session = await hevn.connect.session({ action: 'link', redirectUri: 'https://your.site/hevn/callback' });
const linked = await hevn.connect.link(code); // { id: 'cl_…', status, baseSmartWallet, … }

// 2. From then on the client is addressed by its id, kept in your own signed session.
const client = hevn.connect.client(linked.id);
await client.banks.open({ product: 'eu' }); // a virtual account that settles on the client's wallet

// 3. Book a payout. It waits for its holder: authorization "client", no approval to sign.
const payout = await client.payouts.book({ contactId: 'ct_3K9…', amount: '500.00' }, { idempotencyKey: 'order-1187' });
const signing = await hevn.connect.session({ action: 'sign', payoutId: payout.id, redirectUri: 'https://your.site/hevn/callback' });
// the holder approves at signing.url; then poll client.payouts.get(payout.id)
```

`payouts.book` throws `IntentRefused` (`authorization_kind`) when the answer is anything but a payout that waits for
its holder. `payouts.send`, `payouts.confirm`, `swaps.send` and `accounts.open` do not exist on this handle: the API
refuses each with `403 account_not_controlled`. An individual verifies their identity in a `verify` session:
`hevn.connect.session({ action: 'verify', clientId, redirectUri })`.

### The sign-in window (browser)

`@hevn/dapi-sdk/browser` runs on your site. Only your server can start the window: it asks HEVN for a short-lived
session, and the browser runs the URL it gets back. The window takes nothing else from the URL, so nobody can open it
in your name or send its result to another site.

```ts
import { HevnConnect } from '@hevn/dapi-sdk/browser';

button.onclick = async () => {
  const hevn = HevnConnect.open({ environment: 'sandbox' });
  const { url } = await (await fetch('/api/hevn/session', { method: 'POST', body: JSON.stringify({ action: 'link' }) })).json();
  const { code } = await hevn.link(url, { email: emailInput.value });
  await fetch('/api/hevn/link', { method: 'POST', body: JSON.stringify({ code }) });
};

payButton.onclick = async () => {
  const hevn = HevnConnect.open({ environment: 'sandbox' });
  const { url } = await (await fetch('/api/hevn/pay', { method: 'POST' })).json();
  const { status, payoutId, reference } = await hevn.sign(url);
};
```

- Configure the window in the HEVN app: Developer console → **Sign-in window**. **Allowed origins**
  lists the sites a session may return to (`https://…`; `http://localhost:<port>` for development);
  `connect.session` refuses any other `redirectUri` with `redirect_uri_not_allowed`. To brand the window
  with your title, logo and colours, write to HEVN; without them it shows HEVN's own look.
- Pass `email` to `link` (or `run`) when you already ask for it in your own UI. The window then sends a
  one-time code to that address and asks only for the code; the address can't be changed there. The
  code is typed in the HEVN window, never in your page: it signs the person in to their own wallet.
  Without `email` the window lets the person sign in with Google.
- A `verify` session sends a linked individual through identity verification in the window: `hevn.verify(url)`
  answers `{ status }`. The status is a hint for your UI; read `client.profile()` (`verifiedAt`) before acting on
  it. An unknown or unlinked client answers `client_not_found`, a business `verification_not_applicable`.
- A `sign` session needs a payout of an account linked to you that still awaits its holder's
  signature: otherwise `payout_not_found` or `payout_not_awaiting_signature`.
- Call `HevnConnect.open()` synchronously inside the click handler, before any `await`, or the browser
  blocks the window. `link`, `sign` and `run` navigate it once the session URL is there. With
  `environment` or `appUrl` set, a session URL for another origin is refused with `invalid_session`.
- `HevnConnect.open({ display: 'tab' })` opens HEVN in a new browser tab instead of a popup window.
- The `redirectUri` page calls `HevnConnect.complete()` once. It hands the result back over a
  `BroadcastChannel` and closes the window; only the result carrying the session's `state` settles the
  call. A sign-in through Google cuts the window off from your page, so the result never travels
  through `window.opener`.
- A refusal rejects with `HevnConnectError` and its `code`: `access_denied`, `not_found`,
  `already_linked`, `unsupported`, `failed`, `invalid_session`, `popup_blocked`, `timeout` or `aborted`.

`demo-app/` is this integration as a small Next.js site.

## External wallets

A full whitelabel with no HEVN screen ([docs](https://github.com/hevn-inc/docs/blob/main/external-wallets/overview.mdx)). Your backend creates a company
client, registers a wallet address the customer holds as an **external account**, and money settles as USDC on that
address. HEVN enables client creation per integrator; until then `externalWallets.create` answers
`403 client_creation_not_enabled`.

```ts
const created = await hevn.externalWallets.create({ name: 'Northwind LLC', email: 'ops@northwind.example' }, { idempotencyKey: 'client-1042' });
const client = hevn.externalWallets.client(created.id); // status "provisioning" until it holds an external account

const account = await client.accounts.register({ chain: 'base', address: '0x8ba1…', label: 'Treasury' });
// { accountId: 'acc_…', kind: 'external', asset: 'USDC', chain, address, label, balance, syncedAt, createdAt }
await client.kyb.submit({ company, people, documents }); // then client.kyb.complete()
await client.banks.open({ product: 'us', accountId: account.accountId }); // deposits are delivered to the address
```

While HEVN reviews the client request, `accounts.register` answers `404 account_not_found`: repeat it with the same
body. Adding the same address with the same label answers the same account; another label is refused with
`account_address_taken`, and an address HEVN cannot take with `account_address_refused`. `accounts.archive` closes
the virtual accounts opened on the account. An external account sits on `base`, `arb`, `eth`, `op`, `pol` or `sol`,
holds USDC, and its `balance` is a string read from the network at most once a minute: compare it as a number.

| Call                                                                               | What the external account does                                                                                                                                      |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payouts.book({ contactId, amount, sourceAccount: 'acc_…' }, { transfer }, { … })` | Funds the payout by sending USDC itself. Base accounts only; see below.                                                                                             |
| `payins.create({ …, originChainId, destinationAccount: 'acc_…', refundAddress })`  | Receives an on-chain payin as USDC on its own network. `refundAddress` is required (`refund_address_required`); a `rail` answers `account_destination_unsupported`. |
| `banks.open({ product, accountId: 'acc_…' })`, `banks.get(product, { accountId })` | Receives the deposits of that virtual account. Products that cannot deliver to an address answer `account_destination_unsupported`.                                 |
| `transactions.list({ accountId })`, `transactions.summary`, `transactions.export`  | Filters the ledger to the transfers HEVN arranged for the account; each row carries `accountId`.                                                                    |

### A payout the customer's wallet funds

`payouts.book` on this handle takes the external account as `sourceAccount` and answers `authorization: "wallet"`.
There is no approval, nothing is signed with the developer key and a confirm is refused (`invalid_request`,
`details.reason: "funded_by_wallet_transfer"`). The answer carries `transfer` instead: the exact USDC transfer the
customer's wallet has to send.

```ts
const { payout, transfer } = await client.payouts.book(
  { contactId: 'ct_3K9…', amount: '250.00', sourceAccount: account.accountId, bankId: 'bnk_7Lm…' },
  { transfer: { from: account.address, amount: '250.00' } },
  { idempotencyKey: 'order-1188' },
);
// transfer: { chain, chainId, token, tokenAddress, fromAddress, toAddress, amount, amountAtomic, expiresAt }
```

A bank payout from an `acc_` account names the bank account it goes through: `bankId` must be a virtual account
opened on that same account (`banks.open({ product, accountId })`). Without it the call answers
`422 payout_bank_required`; a bank account of the main wallet or of another account answers
`409 payout_bank_mismatch`. An on-chain payout needs no `bankId`.

Have the wallet send `amountAtomic` of `tokenAddress` from `fromAddress` to `toAddress` before `expiresAt`. A
transfer from any other address, or mined later, does not fund the payout. The payout stays `awaitingSignature`
until the transfer is seen on chain, then moves on by itself: poll `payouts.get(payout.id)`. Repeating the call
with the same `Idempotency-Key` answers the same transfer, and no `transfer` once the payout has moved.

`book` checks the instruction before returning it (`IntentVerifier.walletTransfer`) and throws `IntentRefused`
with `transfer_mismatch` otherwise: the chain is the environment's, `tokenAddress` is the known contract of
`token` (USDC unless you expect another), `fromAddress` is the address you passed, `toAddress` is neither the
sender nor the token contract, `amount` and `amountAtomic` agree and equal your amount when you pass one, and
`expiresAt` is in the future. The address HEVN asks you to pay cannot be derived by the SDK, so it is returned
as it came. An answer that is not `wallet` is refused with `authorization_kind`.

A client created through the API has no wallet at HEVN: no swaps, no escrow, no sub accounts, and
`balance()` has no row for an external account; read `accounts.get(accountId).balance`.

## Your integrator account

`hevn.own` is your own integrator account. The developer key signs only for it: its main wallet and its sub
accounts. It never signs for a customer's money; for your customers use HEVN Connect, or external wallets when you
run your own wallet infrastructure. The routes need your own `cl_…` id in `X-Hevn-Account`; the handle takes it from
the session, so there is nothing to look up.

```ts
const { own } = hevn;
const { prepared, receipt } = await own.payouts.send(
  { contactId: 'ct_3K9…', amount: '5.00' }, // a bank contact also takes bankId: options[].bankId of its capabilities
  { debit: { token: 'USDC', amount: '5.00', address: '0x8f3b…' } },
  { idempotencyKey: 'order-1187' },
);
console.log(prepared.id, receipt.status, receipt.transactionHash);

await own.swaps.send(
  { sourceAccount: 'USDC', destinationAccount: 'EURC', amount: '100' },
  { debit: { token: 'USDC', amount: '100' }, intent: { smartWallet: await own.smartWallet() } },
);
```

`own.payouts.send` and `own.swaps.send` run the whole loop: prepare, **verify**, sign, confirm. If any check fails
they throw `IntentRefused`, which carries a `code` and `details`; nothing is signed and the confirm route is never
called. An answer may be a `debit` or an `intent`; pass an expectation for each kind you accept. The low-level
pieces are there too: `payouts.create` / `payouts.verify` / `payouts.confirm`, or `IntentVerifier` and
`DeveloperKey` with your own HTTP stack. The escrow routes are wrapped as `hevn.escrow`.

## Sub accounts

A sub account is a further wallet on Base that HEVN opens inside your own account: its own address, balance, ledger
and virtual accounts, controlled by the same keys as your main wallet ([docs](https://github.com/hevn-inc/docs/blob/main/sub-accounts/overview.mdx)). A
platform opens one per customer, so each has unique account details and a unique wallet address while the platform
keeps signing with its one developer key. Use an external account when the customer keeps custody and signs for
themselves; use a sub account when the money stays under your control and you only need it kept apart.

```ts
const investor = await own.accounts.open({ label: 'investor-1042' });
// { accountId: 'acc_…', kind: 'sub', asset: 'USDC', chain: 'base', address: '0x…', label, balance, syncedAt, createdAt }
await own.banks.open({ product: 'us', accountId: investor.accountId }); // account details of this investor
await own.balance(); // accounts: [{ account: 'USDC', … }, { account: 'USDC', accountId: 'acc_…', … }]

await own.payouts.send(
  { contactId: 'ct_3K9…', amount: '250.00', sourceAccount: investor.accountId, bankId: 'bnk_7Lm…' }, // bankId: a bank contact only
  { debit: { token: 'USDC', amount: '250.00' } },
  { idempotencyKey: 'redemption-1188' },
);
await own.swaps.send({ sourceAccount: investor.accountId, destinationAccount: 'USDC', amount: '40.00' }, { debit: { token: 'USDC', amount: '40.00' } });
```

Opening is idempotent by `label` and `asset`: a label a sub account of yours already carries in that token answers
that account, and an open without a label always creates another. Use your own customer id as the label. `asset`
picks the token the account holds for good, `'USDC'` (the default) or `'RD'`; virtual accounts, payouts and moves
of the account follow that token. The address takes deposits at once. An account whose main wallet is not
protected by co-signing answers `safe_mode_required`, and a sub account cannot be archived
(`account_archive_unsupported`). `accounts.open` exists on `hevn.own` only.

| Call                                                                     | What the sub account does                                                                                                                         |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payouts.send({ contactId, amount, sourceAccount: 'acc_…' }, { debit })` | Pays from its own balance. The answer is `authorization: "debit"`, co-signed with the developer key; never `"wallet"`.                            |
| `swaps.send({ sourceAccount, destinationAccount, amount }, { debit })`   | Moves money between the main wallet and a sub account, or between two sub accounts: same token, one for one, no fee. Either side takes an `acc_`. |
| `payins.create({ …, originChainId, destinationAccount: 'acc_…' })`       | Receives an on-chain payin at its address in the token it holds (USDC or RD), no `refundAddress`.                                                 |
| `banks.open({ product, accountId: 'acc_…' })`                            | Receives the deposits of that virtual account. Products that cannot deliver to it answer `account_destination_unsupported`.                       |
| `balance()`, `transactions.list({ accountId })`, `summary`, `export`     | One balance entry per sub account, carrying `accountId`; the ledger filtered to the account.                                                      |
| `sandbox.deposit({ amount, accountId: 'acc_…' })`                        | Sandbox only: the faucet sends the token the sub account holds to its address.                                                                    |

A payout to a bank contact always names the bank account it goes through, whatever pays it: `bankId` is required
for `USDC`, `EURC` and every `acc_` source (`FDIC_USD` alone is exempt), or the call answers
`422 payout_bank_required`. From a sub account it is a bank account opened on that sub account
(`banks.list({ accountId })`); from the main wallet it is `options[].bankId` of the contact's capabilities. A bank
account opened on another account answers `409 payout_bank_mismatch`, an unknown or inactive one `400`. On-chain
and email contacts and moves take no `bankId`.

Your own account can also hold external accounts (`own.accounts.register`); a payout from one answers `wallet`, and
`own.payouts.send` returns its checked `transfer` when you pass a `transfer` expectation.

### What is checked for a sub account

The operation that spends from a sub account has the sub account's address as its sender. HEVN returns that
operation next to the debit, so the SDK reads the sender out of what it signs
([What is verified for a debit](#what-is-verified-for-a-debit)) and throws `IntentRefused` before signing:

- **A payout** with an `acc_` `sourceAccount` is never signed as an `intent`. An intent is bound to your
  main wallet, so that answer would spend from another account than the one you named. A `wallet` answer is
  refused unless you passed a `transfer` expectation. What remains is `debit`: `send` reads the account with
  `accounts.sub` and refuses an operation sent by any other wallet, your main wallet included.
- **A move** (`swaps.send` with an `acc_` on either side) reads both accounts first: `accounts.sub` for an `acc_`
  (it must be an account of yours, `kind: "sub"`, on Base, with an address; `account_mismatch` otherwise) and
  `GET /client` for an account key. The response must name the same `sourceAccount` and `destinationAccount`, be
  one for one in one currency with no fee (`account_mismatch`), and be a `debit` whose `address` is the address
  the SDK read for the destination (`debit_mismatch`), signed over an operation sent by the address it read
  for the source. A move can therefore only leave and only pay the accounts of your own that you named.

`accounts.sub(accountId)` is the same check on its own: use it before a payout to refuse an id that is not a sub
account of yours.

## What every account takes

These are the same calls on `hevn.own`, `hevn.connect.client(…)`, `hevn.externalWallets.client(…)` and
`hevn.clients.client(…)`:

| Member         | Calls                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| account        | `profile()`, `update({ phone, address })`, `balance()`                                                                                    |
| `kyb`          | `read()`, `submit(document)`, `complete()`                                                                                                |
| `documents`    | `upload(…)`, `content(documentId, …)`                                                                                                     |
| `contacts`     | `create`, `list`, `get`, `update`, `remove`, `capabilities(contactId, { amount })`                                                        |
| `banks`        | `list({ accountId? })`, `open({ product, accountId? })`, `get(product, { accountId? })`, `rate(product)`: virtual accounts                |
| `payins`       | `create(…)`, `instructions(payinId)`, `get(payinId)`                                                                                      |
| `payouts`      | `preview(rail, amount)`, `get(payoutId)`; booking differs per handle, as above                                                            |
| `transactions` | `list`, `summary`, `get`, `sync`, `export(query, file)`                                                                                   |
| `accounts`     | `list()`, `get(accountId)`: the `acc_…` accounts of both kinds                                                                            |
| `sandbox`      | `deposit` (a bank deposit with `bankId`, the faucet without), `completePayin`, `kybStatus`, `payoutStatus`, `treasury`; 404 in production |
| verbs          | `get`, `post`, `put`, `patch`, `delete` for a route the SDK does not wrap, with the handle's `X-Hevn-Account`                             |

`hevn.catalog.chains()` and `hevn.catalog.rate(from, to)` need no account.

## What is verified before anything is signed

**The payload**, in `AuthorizationPayload.decode`:

- It is strict padded base64 of UTF-8 JSON, and the bytes are **canonical**: sorted keys and no
  whitespace, exactly what HEVN produces. This rules out duplicate-key tricks, where the SDK and Privy
  would read different hashes.
- It is exactly `{version: 1, method: "POST", url, headers, body}`, and `url` is
  `https://api.privy.io/v1/wallets/<walletId>/rpc`.
- Only the headers `privy-app-id`, `privy-request-expiry` and `privy-idempotency-key` are signed.
- The body is a single RPC: `secp256k1_sign {hash}` or `personal_sign {message, encoding: "utf-8"}`.

**The approval**, in `IntentVerifier.approval`:

- `privy-app-id` must be the environment's app, so a sandbox signature can never execute in
  production.
- `privy-request-expiry` must equal `approval.expiresAt`, be in the future, and fall within the
  documented window: 120 s for payouts and swaps, 60 s for escrow.

**Login**, in `IntentVerifier.login`: the challenge must be `personal_sign` of
`I am the owner of {email} {nonce}`, with your `requestExpiry` and an idempotency key bound to your
nonce. A challenge that asks for anything else, such as a hash, is refused.

**Payouts and swaps**, in `IntentVerifier.coSign`:

| `authorization` | Checked against your expectation                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `debit`         | `chainId` is the environment's chain. `token` matches. `amount` and `amountAtomic` agree with each other at the token's decimals and with your amount. `address` is your recipient, when you pass one. `params.hash` is the hash of `debit.operation`, and that operation is one transfer of `amountAtomic` of the token from `sourceAddress` to `address` ([below](#what-is-verified-for-a-debit)). |
| `intent`        | `params.hash` is the Coinbase Smart Wallet replay-safe hash of `intent.digest` for **your own** main wallet on the environment's chain. It must never equal the raw digest. Pin the wallet yourself in the `intent` expectation; `own.smartWallet()` reads it from `GET /client`.                                                                                                                    |

Two kinds carry nothing to sign: `client` (the holder of a client linked through HEVN Connect signs in the sign-in
window) and `wallet` (an external account sends the funding transfer, checked as described under
[External wallets](#external-wallets)). Neither ever reaches the signing step. `hevn.own.payouts.send` refuses a
`client` answer, since your own account never waits for a holder, and a `wallet` answer that carries an approval.

A response is refused when its `authorization` kind has no expectation. You can also pin the `quote`:
`fromAmount`, `toAmount`, the currencies, `sourceAccount`, `minToAmount` and `maxFeeAmount`. Pin
`sourceAccount` rather than `fromCurrency` to tell where a payout is paid from: a `USDC` debit and an
`FDIC_USD` payout can both be priced in `USD`.

**Escrow**, in `IntentVerifier.escrow`: the verb, `idempotencyKey`, `amount`, `feeBps` and status
`awaitingSignature` are checked, plus a 60 s `secp256k1_sign` approval.

### What is verified for a debit

A `debit` approval signs one hash: the ERC-4337 v0.6 `userOpHash` of the operation in `debit.operation`. Before
signing, `IntentVerifier.debit` (through `UserOperation.verify`) checks, and refuses with `operation_mismatch`
(`details.field` names the check) otherwise:

| Check        | What must hold                                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `operation`  | The debit carries its operation. A response without one is refused, never signed on the description alone.                                                                                 |
| `hash`       | `keccak256(abi.encode(keccak256(packed operation), entryPoint, chainId))`, recomputed from `debit.operation` and the environment's chain id, equals `params.hash` in the payload you sign. |
| `entryPoint` | It is the canonical v0.6 entry point, `0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789`.                                                                                                        |
| `sender`     | `operation.sender` is `debit.sourceAddress`, which is the wallet you expected (`debit.from`), when one is known. An operation that reaches the wallet through another wallet is refused.   |
| `callData`   | It is a canonical `executeBatch((address,uint256,bytes)[])` of the smart wallet.                                                                                                           |
| `calls`      | The batch holds exactly one call. HEVN adds no fee transfer and no approval to a funding operation, so anything beside the transfer is refused.                                            |
| `value`      | The call sends no ETH.                                                                                                                                                                     |
| `token`      | The call targets the contract of `debit.token` on the environment's chain (`TOKENS`).                                                                                                      |
| `call`       | The call is ERC-20 `transfer(address,uint256)` and nothing longer.                                                                                                                         |
| `recipient`  | The transfer pays `debit.address`.                                                                                                                                                         |
| `amount`     | The transfer moves `debit.amountAtomic`.                                                                                                                                                   |
| `initCode`   | Empty, or a `createAccount` call on the Coinbase Smart Wallet factory `0x0BA5ED0c6AA8c49038F819E587E2633c4A9F428a` (the first spend of a wallet deploys it).                               |

**The source wallet.** `payouts.send` and `swaps.send` fill `debit.from` when you leave it out, and only once the
answer is a `debit`: an `acc_` source is read with `accounts.sub`, any other source is your own
`baseSmartWallet` from `GET /client` (or the wallet of your `intent` expectation, when you pinned one). That is
one extra read per debit, and none for an `intent`, `client` or `wallet` answer. The read comes from the same API
as the payout, so it catches an operation built for the wrong account, not a server that lies consistently: pass
`debit.from` yourself to pin an address you stored when you created the account. `payouts.verify` and
`swaps.verify` read nothing; without `from` they bind the operation to `debit.sourceAddress` only.

**Not verified.** The SDK does not know the wallet's signer, so it does not recompute the address `initCode`
deploys: on chain the entry point rejects an operation whose `initCode` does not create exactly `sender`, and
`sender` is checked whatever `initCode` says. `nonce`, the gas limits and prices and `paymasterAndData` are bound
by the hash and otherwise unchecked: they decide who pays the gas and how much (the wallet pays in ETH when no
paymaster does), not where the tokens go. The address a payout funds (`debit.address`) is HEVN's deposit address
for that payout and cannot be derived; pass `debit.address` when you know the recipient, as for an on-chain
payout or a move.

Escrow actions are not debits: they sign an operation on the escrow contract that the API does not return, so
`IntentVerifier.escrow` still checks the described action and the approval only.

## Confirm policy

`hevn.own.confirmUntilSettled` implements the table in
[Signing → Retrying a confirm](https://github.com/hevn-inc/docs/blob/main/developers/signing.mdx#retrying-a-confirm):

- `202`, network errors, `funding_in_progress` and `bundler_*`: confirm again, with backoff.
- `already_funded`: success.
- `funding_attempt_expired`, or `200 failed`: re-open with the **same** `Idempotency-Key` and verify
  the fresh approval again. `reopenAttempts` controls how many times (default 2).
- `200 submitted` with a `pollUrl`: the signature is used, so the payment is read at `pollUrl` and never confirmed
  again. A read that fails, or still says `awaitingSignature`, is read again. At `deadlineMs` the receipt is
  returned as `submitted` (accepted and still settling) instead of failing: keep reading `swaps.get` / `payouts.get`.
- A replay of a swap that was already funded answers `submitted`, `settled` or `failed` with no `approval`: `send`
  returns it as it stands and confirms nothing.

Escrow prepares the action again on `410 approval_expired` and `409 approval_consumed`. It then calls
`sync` on the deal until the action leaves `signing` / `submitted`.

## Layout

| File                 | Contents                                                                                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/client.ts`      | `Hevn` and its entry points `own` / `connect` / `externalWallets`; the handles `IntegratorAccount`, `ConnectClient`, `ExternalWalletClient`, `ClientHandle`; the co-sign loop, escrow, and thin wrappers for every other route |
| `src/key.ts`         | `DeveloperKey`: load, generate, sign as DER base64, fingerprint. `PublicKeys`: parse SPKI and verify. `Signatures`: wire-format check and P1363 → DER                                                                          |
| `src/payload.ts`     | `AuthorizationPayload.decode`, `IntentRefused`                                                                                                                                                                                 |
| `src/verify.ts`      | `IntentVerifier`: login, approval, debit, intent, wallet transfer, sub account, move, quote, escrow                                                                                                                            |
| `src/operation.ts`   | `UserOperation`: v0.6 hash, `executeBatch` and `transfer` codecs, the debit operation check. `Abi`: words and selectors                                                                                                        |
| `src/http.ts`        | `Http` (429 / `Retry-After`), `Session` (challenge → token → refresh), `HevnApiError`, `pollUntil`                                                                                                                             |
| `src/intents.ts`     | Wire types: `Payout`, `Swap`, `EscrowActionResult`, `Approval`, `Debit`, `Intent`, `WalletTransfer`, `ClientAccount`, `Rail`, `Payin`, `Sandbox*`, `Expected*`                                                                 |
| `src/environment.ts` | `sandbox` / `production`: API base URL, chain id, Privy app id, and USDC / EURC / RD on Base                                                                                                                                   |
| `src/browser.ts`     | `HevnConnect`: the sign-in window for linking an account, approving its payouts and verifying its holder in the browser                                                                                                        |

## Examples

Every example is a short script for one realistic job, grouped by entry point.

| Example                                                     | What it does                                                                                                                                                                 |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`examples/common/`**                                      | What every account takes. `<own\|cl_…>` is your own account or a client of either integration                                                                                |
| `login.ts`                                                  | Opens a session with the developer key, reads your own account and lists your clients                                                                                        |
| `onboard.ts <cl> [phone] [paper.pdf]`                       | Writes the KYB document (company, people, papers), files the application, approves it as the sandbox reviewer and polls its status                                           |
| `kyb-rfi.ts <cl> [paper.pdf]`                               | After onboarding: the (sandbox) reviewer sends it back; the client replaces a paper, writes a value onto an upload by hand, completes again and the next attempt is approved |
| `virtual-account.ts <own\|cl> [product]`                    | Reads a product (`eu`, `us`, …), requests its virtual account, prints what it still waits on or its account details                                                          |
| `payin.ts <own\|cl> [amount] [currency] [method]`           | Quotes a deposit, prints the payer's instructions, settles it (sandbox) and waits for the credit                                                                             |
| `sandbox-wire.ts <own\|cl> [amount]`                        | An unsolicited wire to the account details, played by the sandbox                                                                                                            |
| `ledger.ts <own\|cl> [since] [out dir]`                     | Walks the ledger with a cursor, totals it, exports CSV, a receipt and a statement                                                                                            |
| **`examples/connect/`**                                     | HEVN Connect                                                                                                                                                                 |
| `link.ts <redirectUri> [code]`                              | Starts a `link` session for the sign-in window; with the code the window returned, exchanges it for the client and reads its balance                                         |
| `payout.ts <cl> <ct> <amount> <redirectUri>`                | Books a payout that waits for its holder, creates the `sign` session they approve it in, and polls the payout                                                                |
| **`examples/external-wallets/`**                            | External wallets                                                                                                                                                             |
| `client.ts <legal name> <email> <address> [chain] [phone]`  | Creates a company client, registers the customer's wallet as its external account and waits until the client is ready                                                        |
| `account.ts <cl> <address> [chain] [label] [keep\|archive]` | Registers an address as an external account, lists the client's accounts with their USDC balances, and optionally archives it                                                |
| `bank.ts <cl> <acc> [product]`                              | Requests a virtual account that delivers to an external account, reads it back by `accountId` and lists the account's ledger rows                                            |
| `payin.ts <cl> <acc> <refund> [amount] [chain] [currency]`  | Quotes an on-chain payin delivered to an external account, with the refund address, and prints the deposit instructions                                                      |
| `payout.ts <cl> <acc> <bnk> <ct> <amount>`                  | Books a payout funded by an external account, checks and prints the transfer its wallet must send, and waits for the payout to move on                                       |
| **`examples/sub-accounts/`**                                | Sub accounts of your own account                                                                                                                                             |
| `open.ts <label> [label …]`                                 | Opens one sub account per label (one per customer), lists the accounts of both kinds and prints the balance entry of each sub account                                        |
| `bank.ts <label> [product]`                                 | Gives a customer a wallet address and account details of their own: opens the sub account, requests a virtual account on it and lists its ledger                             |
| `move.ts <acc> <amount> [acc]`                              | Moves money from a sub account to your main wallet and back, and to another sub account                                                                                      |
| `payout.ts <acc> <ct> <amount> [bnk\|0xrecipient]`          | Pays a saved contact from a sub account (a bank contact through its `bnk_`), co-signing the debit with the developer key                                                     |
| `rd.ts <label> [amount]`                                    | Opens a sub account that holds RD, requests a virtual account that settles in RD and moves RD into it from the main wallet (production: the sandbox issues no RD)            |
| **`examples/own-account/`**                                 | Your own main wallet, signed with the developer key                                                                                                                          |
| `payout.ts <ct> <amount> [0xrecipient]`                     | Pays a saved contact from your main wallet, checking the debit before signing                                                                                                |
| `sandbox-transfer.ts <cl_to> [amount]`                      | A faucet credit to your main wallet, then an on-chain payout to a client                                                                                                     |
| `bank-payout.ts [amount] [settled\|refunded\|failed]`       | Saves a SEPA beneficiary, prices it, pays it, and moves the partner side (sandbox)                                                                                           |
| `payroll.ts <run-id> [amount]`                              | Pays two contractors with keys derived from the run, so re-driving a run never pays twice                                                                                    |
| `swap.ts [from] [to] [amount]`                              | Previews and books a swap between the accounts of your main wallet; refused in the sandbox                                                                                   |
| `arb-account.ts [amount]`                                   | Reads the `USDC_ARB` account (USDC on Arbitrum, at your main wallet's address), where to deposit to it, its ledger rows, and the refusal to spend from it                    |

```bash
export HEVN_KEY_PEM=./hevn-sandbox.pem HEVN_EMAIL=integrator@example.com  # HEVN_ENV=production for prod
# HEVN_API_URL=http://localhost:8010/dapi/v1 HEVN_PRIVY_APP_ID=<its Privy app> point everything at a local backend
node examples/common/login.ts
node examples/sub-accounts/open.ts customer-1042
node examples/external-wallets/account.ts cl_7YQ2Kf3mN8 0x8ba1f109551bD432803012645Ac136ddd64DBA72
```

## Terminal app

[`cli/`](cli/README.md) is a full-screen terminal app for your own integrator account, built on this SDK: balances,
sub accounts, payments from the main wallet or a sub account, recipients, deposits and activity, with a signing
prompt in front of every `payouts.send` and `swaps.send`. `cd cli && npm install && npm start` runs it with the same
`HEVN_KEY_PEM` and `HEVN_EMAIL`; `npm run preview` shows the whole app on demo data without a key.

## Tests

```bash
npm test             # unit tests: nothing leaves the machine
npm run typecheck
npm run format       # prettier; format:check in CI
```

The payload and hash vectors in `_tests/fixtures.ts` come from HEVN's own server-side encoder, so a change on either
side shows up as a failing test. `_tests/client.test.ts` also holds the `@ts-expect-error` cases that keep the three
entry points apart.

### End to end, against the sandbox

The e2e suites call the live sandbox and move testnet money. They read `HEVN_EMAIL` and `HEVN_KEY_PEM` from the
environment or `./.env` (`HEVN_KEY_PEM` there may also hold the PEM inline), and skip as a whole without them.
The harness is `_tests/e2e/harness.ts`. Every suite stays inside the sandbox limits: 0.10–1 per bank credit, a
faucet that only tops up a wallet holding less than 1, at most 1 per payout, 60 money calls an hour.

| Command                             | Suite                                              | What it needs beyond the credentials                                                                               |
| ----------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `npm run test:e2e:sub-accounts`     | `sub-accounts.e2e.ts`                              | A main wallet protected by co-signing. A verified integrator account for the virtual-account step                  |
| `npm run test:e2e:external-wallets` | `external-wallets.e2e.ts`                          | The client-creation grant (or `E2E_EXTERNAL_CLIENT_ID`). `E2E_FUNDER_KEY` for the two steps that send the transfer |
| `npm run test:e2e:own-account`      | `own-account.e2e.ts`: runs `examples/own-account/` | An integrator account that may pay a bank contact, for the bank payout and payroll steps                           |
| `npm run test:e2e`                  | All three, one after another                       |                                                                                                                    |

**Own account** (`own-account.e2e.ts`) runs the scripts in `examples/own-account/` as child processes and checks the
money afterwards: a 0.10 payout from your main wallet to a fresh address (read on chain through
`_tests/e2e/wallet.ts`), a transfer to a ready client when there is one, a SEPA payout settled and another refunded,
a payroll run driven twice that pays once, the `USDC_ARB` account, and the swap refusal. The main wallet is topped up
from the faucet when it runs low.

**Sub accounts** (`sub-accounts.e2e.ts`) runs on your own account: opens two USDC sub accounts (the same two on every
run: they are found again by label, `E2E_SUB_LABEL`, default `e2e-sub`), reads them, credits one from the faucet with
`accountId`, opens a `us` virtual account on it and plays a bank deposit, moves USDC sub → main wallet → sub → the
other sub, pays 0.10 USDC from a sub account to a fresh address with the co-signed debit, reads the ledger by
`accountId`, and checks the refusals (`asset: 'RD'`, an archive, a sub account for a client, a payout over the cap).
When it ends it sweeps both sub accounts back into your main wallet. A step whose precondition is missing skips with
its reason: `safe_mode_required`, a virtual account that stays `preparing` with its blockers, a sub account that
already holds 1 USDC.

**External wallets** (`external-wallets.e2e.ts`) creates one company client (found again by its email on later runs,
so it counts once against the sandbox's client limit), registers a wallet generated for the run as its external
account, gets the KYB application approved through the sandbox, opens a `us` virtual account on the account, plays a
1.00 bank deposit and checks the USDC on chain, then books two payouts from the account: one driven to `settled`,
one to `refunded`. It archives the account when it ends.

- Without the grant, `externalWallets.create` answers `403 client_creation_not_enabled` and every step skips. While
  HEVN still reviews the client request the suite skips after two minutes; run it again later.
- The sandbox faucet refuses an external account, so the wallet's USDC comes from the emulated bank deposit. Its gas
  does not: set `E2E_FUNDER_KEY` to the hex private key of a Base Sepolia address holding ETH (a public faucet funds
  one; 0.0002 ETH is sent per run, and missing USDC is topped up from it too when it has any). Without it the suite
  books the payout, verifies the transfer instruction and the refusals around it, and skips the two steps that send.
- `E2E_BASE_RPC_URL` picks the Base Sepolia RPC (default `https://sepolia.base.org`), `E2E_EXTERNAL_CLIENT_EMAIL` the
  client's email.
- The wallet is `_tests/e2e/wallet.ts`, built on `viem`. `viem` is a devDependency of the tests only: nothing under
  `src/` imports it.

## Documentation

| Topic                                                                | Link                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Choosing an integration                                              | [general/build-on-hevn](https://github.com/hevn-inc/docs/blob/main/general/build-on-hevn.mdx), [developers/overview](https://github.com/hevn-inc/docs/blob/main/developers/overview.mdx)                                                                                                                                                                                                                  |
| HEVN Connect                                                         | [connect/overview](https://github.com/hevn-inc/docs/blob/main/connect/overview.mdx), [quickstart](https://github.com/hevn-inc/docs/blob/main/connect/quickstart.mdx), [sign-in-with-hevn](https://github.com/hevn-inc/docs/blob/main/connect/sign-in-with-hevn.mdx), [money-movement](https://github.com/hevn-inc/docs/blob/main/connect/money-movement.mdx)                                              |
| External wallets                                                     | [external-wallets/overview](https://github.com/hevn-inc/docs/blob/main/external-wallets/overview.mdx), [quickstart](https://github.com/hevn-inc/docs/blob/main/external-wallets/quickstart.mdx), [external-accounts](https://github.com/hevn-inc/docs/blob/main/external-wallets/external-accounts.mdx), [money-movement](https://github.com/hevn-inc/docs/blob/main/external-wallets/money-movement.mdx) |
| Sub accounts                                                         | [sub-accounts/overview](https://github.com/hevn-inc/docs/blob/main/sub-accounts/overview.mdx), [quickstart](https://github.com/hevn-inc/docs/blob/main/sub-accounts/quickstart.mdx), [money-movement](https://github.com/hevn-inc/docs/blob/main/sub-accounts/money-movement.mdx)                                                                                                                         |
| Developer key and sessions: P-256, IP allowlist, `X-Hevn-Account`    | [developers/authentication](https://github.com/hevn-inc/docs/blob/main/developers/authentication.mdx)                                                                                                                                                                                                                                                                                                     |
| Signing: what you sign, what HEVN verifies, the confirm retry policy | [developers/signing](https://github.com/hevn-inc/docs/blob/main/developers/signing.mdx)                                                                                                                                                                                                                                                                                                                   |
| Conventions: money, ids, idempotency, pagination                     | [developers/conventions](https://github.com/hevn-inc/docs/blob/main/developers/conventions.mdx)                                                                                                                                                                                                                                                                                                           |
| Accounts: account keys and `acc_…` ids                               | [developers/accounts](https://github.com/hevn-inc/docs/blob/main/developers/accounts.mdx)                                                                                                                                                                                                                                                                                                                 |
| Clients and verification                                             | [developers/clients](https://github.com/hevn-inc/docs/blob/main/developers/clients.mdx)                                                                                                                                                                                                                                                                                                                   |
| Virtual accounts, payins, payouts, swaps                             | [virtual-accounts](https://github.com/hevn-inc/docs/blob/main/developers/virtual-accounts.mdx), [payins](https://github.com/hevn-inc/docs/blob/main/developers/payins.mdx), [payouts](https://github.com/hevn-inc/docs/blob/main/developers/payouts.mdx), [swaps](https://github.com/hevn-inc/docs/blob/main/developers/swaps.mdx)                                                                        |
| Balances and transactions                                            | [developers/balances-and-transactions](https://github.com/hevn-inc/docs/blob/main/developers/balances-and-transactions.mdx)                                                                                                                                                                                                                                                                               |
| Escrow                                                               | [developers/escrow](https://github.com/hevn-inc/docs/blob/main/developers/escrow.mdx)                                                                                                                                                                                                                                                                                                                     |
| Sandbox and going live                                               | [developers/sandbox](https://github.com/hevn-inc/docs/blob/main/developers/sandbox.mdx)                                                                                                                                                                                                                                                                                                                   |
| Reference: HTTP client, errors, rails                                | [client](https://github.com/hevn-inc/docs/blob/main/developers/reference/client.mdx), [errors](https://github.com/hevn-inc/docs/blob/main/developers/reference/errors.mdx), [rails](https://github.com/hevn-inc/docs/blob/main/developers/reference/rails.mdx)                                                                                                                                            |
| Live OpenAPI, served by the API itself                               | [sandbox `/dapi/v1/docs`](https://sandbox-api.hevn.finance/dapi/v1/docs), [`/dapi/v1/openapi.json`](https://sandbox-api.hevn.finance/dapi/v1/openapi.json)                                                                                                                                                                                                                                                |
