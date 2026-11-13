# @hevn/dapi-sdk

Node.js SDK for the HEVN whitelabel API (`/dapi/v1`). It covers developer-key login, acting for a
client, and the prepare → **verify** → sign → confirm loop behind every payout, swap and escrow
action. Before anything is signed, the SDK checks that what HEVN asks you to sign is the payment you
asked for.

It is the reference client from the
[HTTP client](https://github.com/hevn-inc/docs/blob/main/whitelabel/reference/client.mdx) page, with
the verification layer the guides describe in prose turned into code.

Requires Node ≥ 22.18. Node runs the TypeScript sources directly, so there is no build step. The one
runtime dependency is `@noble/hashes`, for keccak-256.

## Documentation

| Topic                                                                | Link                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview                                                             | [whitelabel/overview](https://github.com/hevn-inc/docs/blob/main/whitelabel/overview.mdx)                                                                                                                                                                                                                                                                                                                              |
| Quickstart, from an empty sandbox account to money on chain          | [whitelabel/quickstart](https://github.com/hevn-inc/docs/blob/main/whitelabel/quickstart.mdx)                                                                                                                                                                                                                                                                                                                          |
| Developer key: P-256, IP allowlist, rotation                         | [whitelabel/developer-key](https://github.com/hevn-inc/docs/blob/main/whitelabel/developer-key.mdx)                                                                                                                                                                                                                                                                                                                    |
| Sessions: challenge, token, refresh, `X-Hevn-Account`                | [whitelabel/sessions](https://github.com/hevn-inc/docs/blob/main/whitelabel/sessions.mdx)                                                                                                                                                                                                                                                                                                                              |
| Signing: what you sign, what HEVN verifies, the confirm retry policy | [whitelabel/signing](https://github.com/hevn-inc/docs/blob/main/whitelabel/signing.mdx)                                                                                                                                                                                                                                                                                                                                |
| Conventions: money, ids, idempotency, pagination                     | [whitelabel/conventions](https://github.com/hevn-inc/docs/blob/main/whitelabel/conventions.mdx)                                                                                                                                                                                                                                                                                                                        |
| Payouts                                                              | [whitelabel/payouts](https://github.com/hevn-inc/docs/blob/main/whitelabel/payouts.mdx)                                                                                                                                                                                                                                                                                                                                |
| Swaps                                                                | [whitelabel/swaps](https://github.com/hevn-inc/docs/blob/main/whitelabel/swaps.mdx)                                                                                                                                                                                                                                                                                                                                    |
| Escrow and escrow actions                                            | [whitelabel/escrow](https://github.com/hevn-inc/docs/blob/main/whitelabel/escrow.mdx), [whitelabel/escrow-actions](https://github.com/hevn-inc/docs/blob/main/whitelabel/escrow-actions.mdx)                                                                                                                                                                                                                           |
| Clients, payins, virtual accounts, balances                          | [whitelabel/clients](https://github.com/hevn-inc/docs/blob/main/whitelabel/clients.mdx), [whitelabel/payins](https://github.com/hevn-inc/docs/blob/main/whitelabel/payins.mdx), [whitelabel/virtual-accounts](https://github.com/hevn-inc/docs/blob/main/whitelabel/virtual-accounts.mdx), [whitelabel/balances-and-transactions](https://github.com/hevn-inc/docs/blob/main/whitelabel/balances-and-transactions.mdx) |
| Sandbox                                                              | [whitelabel/sandbox](https://github.com/hevn-inc/docs/blob/main/whitelabel/sandbox.mdx)                                                                                                                                                                                                                                                                                                                                |
| Errors and limits                                                    | [reference/errors](https://github.com/hevn-inc/docs/blob/main/whitelabel/reference/errors.mdx), [reference/limits](https://github.com/hevn-inc/docs/blob/main/whitelabel/reference/limits.mdx)                                                                                                                                                                                                                         |
| Live OpenAPI, served by the API itself                               | [sandbox `/dapi/v1/docs`](https://sandbox-api.hevn.finance/dapi/v1/docs), [`/dapi/v1/openapi.json`](https://sandbox-api.hevn.finance/dapi/v1/openapi.json)                                                                                                                                                                                                                                                             |

Developer keys are created in the app under **Settings → Partner program → Developer keys**:
[sandbox.gethevn.com](https://sandbox.gethevn.com) for the sandbox, [app.gethevn.com](https://app.gethevn.com)
for production.

## Install

```bash
npm install github:hevn-inc/dapi-sdk
```

## Usage

```ts
import { DeveloperKey, Hevn } from '@hevn/dapi-sdk';

const key = DeveloperKey.fromEnv(); // HEVN_KEY_PEM → P-256 PKCS#8 PEM file
const hevn = Hevn.connect({ key, email: process.env.HEVN_EMAIL!, environment: 'sandbox' });

const northwind = hevn.actingAs('cl_7YQ2Kf3mN8'); // sends X-Hevn-Account
const { prepared, receipt } = await northwind.payouts.send(
  { contactId: 'ct_3K9…', amount: '5.00' },
  { debit: { token: 'USDC', amount: '5.00', address: '0x8f3b…' }, intent: 'client' },
  { idempotencyKey: 'order-1187' },
);
console.log(prepared.id, receipt.status, receipt.transactionHash);
```

If any check fails, `send` throws `IntentRefused`, which carries a `code` and `details`. Nothing is
signed and the confirm route is never called.

```ts
const deal = await hevn.escrow.open({ senderClientId, receiverClientId, token: 'USDC', maxAmount: '100' });
await hevn.escrow.run(deal.deal.id, { action: 'authorize', amount: '100' });
await hevn.escrow.run(deal.deal.id, { action: 'capture', amount: '40', feeBps: 250 });
```

## External accounts

An external account is an address the client holds itself, on `base`, `arb`, `eth`, `op`, `pol` or `sol`. HEVN
never signs for it: it reads its USDC balance and arranges transfers to and from it. Accounts live under the
client selected by `actingAs` and carry `acc_` ids.

```ts
const account = await northwind.accounts.create({ chain: 'base', address: '0x8ba1…', label: 'Treasury' });
const { items } = await northwind.accounts.list(); // active accounts, oldest first
await northwind.accounts.get(account.accountId); // { accountId, kind, chain, address, label, balance, syncedAt, createdAt }
await northwind.accounts.archive(account.accountId); // also closes the bank details opened on it
```

Adding the same address with the same label answers the same account; another label is refused with
`account_address_taken`, and an address HEVN cannot take with `account_address_refused`. An archived id answers
`account_not_found`, and adding the address again creates a new account.

An `acc_` id then goes wherever money is delivered or paid from:

| Call                                                                               | What the account does                                                                                                                                               |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payouts.send({ contactId, amount, sourceAccount: 'acc_…' }, { transfer })`        | Funds the payout by sending USDC itself. Base accounts only; see below.                                                                                             |
| `payins.create({ …, originChainId, destinationAccount: 'acc_…', refundAddress })`  | Receives an on-chain payin as USDC on its own network. `refundAddress` is required (`refund_address_required`); a `rail` answers `account_destination_unsupported`. |
| `banks.open({ product, accountId: 'acc_…' })`, `banks.get(product, { accountId })` | Receives the deposits of those bank details. Products that cannot deliver to an address answer `account_destination_unsupported`.                                   |
| `transactions.list({ accountId })`, `transactions.summary`, `transactions.export`  | Filters the ledger to the rows the account moved; each row carries `accountId`.                                                                                     |

An external account is not a swap endpoint: `swaps` moves money between the client's own `AccountKey` accounts and
its [sub accounts](#sub-accounts) only.

### A payout funded by an external account

With an `acc_` `sourceAccount` the payout answers `authorization: "wallet"`. There is no approval, nothing is
signed with the developer key and `confirm` is refused (`invalid_request`, `details.reason:
"funded_by_wallet_transfer"`). The response carries `transfer` instead: the exact USDC transfer the account's own
wallet has to send.

```ts
const { prepared, transfer } = await northwind.payouts.send(
  { contactId: 'ct_3K9…', amount: '250.00', sourceAccount: account.accountId },
  { transfer: { from: account.address, amount: '250.00' } },
  { idempotencyKey: 'order-1188' },
);
// transfer: { chain, chainId, token, tokenAddress, fromAddress, toAddress, amount, amountAtomic, expiresAt }
```

Have the wallet send `amountAtomic` of `tokenAddress` from `fromAddress` to `toAddress` before `expiresAt`. A
transfer from any other address, or mined later, does not fund the payout. The payout stays `awaitingSignature`
until the transfer is seen on chain, then moves on by itself: poll `payouts.get(prepared.id)`. Repeating the call
with the same `Idempotency-Key` answers the same transfer, and no `transfer` once the payout has moved.

`send` checks the instruction before returning it (`IntentVerifier.walletTransfer`) and throws `IntentRefused`
with `transfer_mismatch` otherwise: the chain is the environment's, `tokenAddress` is the known contract of
`token` (USDC unless you expect another), `fromAddress` is the address you passed, `toAddress` is neither the
sender nor the token contract, `amount` and `amountAtomic` agree and equal your amount when you pass one, and
`expiresAt` is in the future. The address HEVN asks you to pay cannot be derived by the SDK, so it is returned
as it came. A `wallet` answer without a `transfer` expectation is refused, like any other unexpected kind.

The low-level pieces are exported too. You can call `payouts.create` / `payouts.verify` / `payouts.confirm`
yourself, or use `IntentVerifier` and `DeveloperKey` with your own HTTP stack.

## Sub accounts

A sub account is a further wallet of the client on Base that HEVN opens: its own address, balance, ledger and
bank details, controlled by the same keys as the client's wallet. A platform opens one per end customer, so each
investor has unique bank details and a unique wallet address while the platform keeps signing with its one
developer key.

|                 | External account                                       | Sub account                                            |
| --------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| What it is      | An address the customer already holds, on six networks | An extra wallet HEVN opens for the client, on Base     |
| Who signs       | The customer, with their own wallet                    | Your developer key, exactly as for the client's wallet |
| A payout from   | `authorization: "wallet"`: the wallet sends a transfer | `authorization: "debit"`: `send` co-signs and confirms |
| Ledger          | Only the transfers HEVN arranged                       | Every transfer the address sends or receives           |
| `swaps`         | Not a swap endpoint (`account_not_found`)              | Moves to and from the wallet and other sub accounts    |
| `payins.create` | Needs `refundAddress`                                  | No `refundAddress`: refunded like the client's wallet  |
| Archive         | `accounts.archive`                                     | Refused with `account_archive_unsupported`             |

Use an external account when the customer keeps custody and signs for themselves. Use a sub account when the
money stays under the client's control and you only need it kept apart.

```ts
const investor = await northwind.accounts.create({ kind: 'sub', label: 'investor-1042' });
// { accountId: 'acc_…', kind: 'sub', asset: 'USDC', chain: 'base', address: '0x…', label, balance, syncedAt, createdAt }
await northwind.banks.open({ product: 'us', accountId: investor.accountId }); // bank details of this investor
await northwind.clients.balance(); // accounts: [{ account: 'USDC', … }, { account: 'USDC', accountId: 'acc_…', … }]
```

`accounts.create` takes either request: a body without `kind` registers an external account, `{ kind: 'sub',
label?, asset? }` opens a sub account. Creating is idempotent by `label` and `asset`: a label a sub account of the client
already carries in that token answers that account, and a create without a label always opens another. Use your own customer id
as the label. `asset` picks the token the account holds for good, `'USDC'` (the default) or `'RD'`; bank details,
payouts and moves of the account follow that token. The address takes deposits at once. A client whose wallet is
not protected by co-signing answers `safe_mode_required`.

The `acc_` id goes wherever an external account's does, with these differences:

| Call                                                                         | What the sub account does                                                                                                                    |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `payouts.send({ contactId, amount, sourceAccount: 'acc_…' }, { debit })`     | Pays from its own balance. The answer is `authorization: "debit"`, co-signed with the developer key; never `"wallet"`.                       |
| `swaps.send({ sourceAccount, destinationAccount, amount }, { debit })`       | Moves money between the wallet and a sub account, or between two sub accounts: same token, one for one, no fee. Either side takes an `acc_`. |
| `payins.create({ …, originChainId, destinationAccount: 'acc_…' })`           | Receives an on-chain payin at its address in the token it holds (USDC or RD), no `refundAddress`.                                            |
| `banks.open({ product, accountId: 'acc_…' })`                                | Receives the deposits of those bank details. Products that cannot deliver to it answer `account_destination_unsupported`.                    |
| `clients.balance()`, `transactions.list({ accountId })`, `summary`, `export` | One balance entry per sub account, carrying `accountId`; the ledger filtered to the account.                                                 |

```ts
await northwind.payouts.send(
  { contactId: 'ct_3K9…', amount: '250.00', sourceAccount: investor.accountId },
  { debit: { token: 'USDC', amount: '250.00' } },
  { idempotencyKey: 'redemption-1188' },
);
await northwind.swaps.send({ sourceAccount: investor.accountId, destinationAccount: 'USDC', amount: '40.00' }, { debit: { token: 'USDC', amount: '40.00' } });
```

### What is checked for a sub account

The operation that spends from a sub account has the sub account's address as its sender. HEVN returns that
operation next to the debit, so the SDK reads the sender out of what it signs
([What is verified for a debit](#what-is-verified-for-a-debit)) and throws `IntentRefused` before signing:

- **A payout** with an `acc_` `sourceAccount` is never signed as an `intent`. An intent is bound to the client's
  main wallet, so that answer would spend from another account than the one you named. A `wallet` answer is
  refused unless you passed a `transfer` expectation. What remains is `debit`: `send` reads the account with
  `accounts.sub` and refuses an operation sent by any other wallet, the client's main wallet included.
- **A move** (`swaps.send` with an `acc_` on either side) reads both accounts first: `accounts.sub` for an `acc_`
  (it must be this client's, `kind: "sub"`, on Base, with an address; `account_mismatch` otherwise) and
  `GET /client` for an account key. The response must name the same `sourceAccount` and `destinationAccount`, be
  one for one in one currency with no fee (`account_mismatch`), and be a `debit` whose `address` is the address
  the SDK read for the destination (`debit_mismatch`), signed over an operation sent by the address it read
  for the source. A move can therefore only leave and only pay the client's own accounts that you named.

`accounts.sub(accountId)` is the same check on its own: use it before a payout to refuse an id that is not a sub
account of the client.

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
| `intent`        | `params.hash` is the Coinbase Smart Wallet replay-safe hash of `intent.digest` for **your** client's smart wallet on the environment's chain. It must never equal the raw digest. Passing `'client'` reads the wallet from `GET /client` `baseSmartWallet`. You can also pin it yourself.                                                                                                            |

Two kinds carry nothing to sign: `client` (the account holder signs in the HEVN window) and `wallet` (an external
account sends the funding transfer, checked as described under [External accounts](#external-accounts)). Neither
ever reaches the signing step, and a `wallet` answer that carries an approval is refused.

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
answer is a `debit`: an `acc_` source is read with `accounts.sub`, any other source is the client's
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

`confirmUntilSettled` implements the table in
[Signing → Retrying a confirm](https://github.com/hevn-inc/docs/blob/main/whitelabel/signing.mdx#retrying-a-confirm):

- `202`, network errors, `funding_in_progress` and `bundler_*`: confirm again, with backoff.
- `already_funded`: success.
- `funding_attempt_expired`, or `200 failed`: re-open with the **same** `Idempotency-Key` and verify
  the fresh approval again. `reopenAttempts` controls how many times (default 2).

Escrow prepares the action again on `410 approval_expired` and `409 approval_consumed`. It then calls
`sync` on the deal until the action leaves `signing` / `submitted`.

## Sign in with HEVN (browser)

`@hevn/dapi-sdk/browser` runs on your site. The account holder signs in to HEVN in a HEVN window and
approves their own transfers there, so your developer key never holds their money: a payout for a
linked account answers with `authorization: "client"` and carries no approval to sign.

Only your server can start the window. It asks HEVN for a short-lived sign-in session, and the browser
runs the URL it gets back. The window takes nothing else from the URL, so nobody can open it in your
name or send its result to another site.

```ts
const session = await hevn.connect.sessions.create({ action: 'link', redirectUri: 'https://your.site/hevn/callback' });

const payout = await hevn.actingAs(clientId).payouts.create({ contactId, amount });
const signing = await hevn.connect.sessions.create({ action: 'sign', payoutId: payout.id, redirectUri: 'https://your.site/hevn/callback' });

const verifying = await hevn.connect.sessions.create({ action: 'verify', clientId, redirectUri: 'https://your.site/hevn/callback' });
```

`create` answers `{ url, state, expiresAt }`. The session lasts about ten minutes; `state` is the value
the window sends back to your `redirectUri`.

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

Your server exchanges the code with `hevn.clients.link(code)` and creates payouts with `X-Hevn-Account` as
usual; `payouts.send` returns at once for such an account, without signing.

- Configure the window in the HEVN app: Developer console → **Sign-in window**. **Allowed origins**
  lists the sites a session may return to (`https://…`; `http://localhost:<port>` for development);
  `sessions.create` refuses any other `redirectUri` with `redirect_uri_not_allowed`. To brand the window
  with your title, logo and colours, write to HEVN; without them it shows HEVN's own look.
- Pass `email` to `link` (or `run`) when you already ask for it in your own UI. The window then sends a
  one-time code to that address and asks only for the code; the address can't be changed there. The
  code is typed in the HEVN window, never in your page: it signs the person in to their own wallet.
  Without `email` the window lets the person sign in with Google.
- A `verify` session sends a linked individual through identity verification in the window: `hevn.verify(url)`
  answers `{ status }`. The status is a hint for your UI; read `clients.current()` (`verifiedAt`) before acting on
  it. An unknown or unlinked client answers `client_not_found`, a business `verification_not_applicable`.
- A `sign` session needs a payout of an account linked to you that still awaits its holder's
  signature: otherwise `payout_not_found` or `payout_not_awaiting_signature`.
- Call `HevnConnect.open()` synchronously inside the click handler, before any `await`, or the browser
  blocks the window. `link`, `sign` and `run` navigate it once the session URL is there. With
  `environment` or `appUrl` set, a session URL for another origin is refused with `invalid_session`.
- The `redirectUri` page calls `HevnConnect.complete()` once. It hands the result back over a
  `BroadcastChannel` and closes the window; only the result carrying the session's `state` settles the
  call. A sign-in through Google cuts the window off from your page, so the result never travels
  through `window.opener`.
- A refusal rejects with `HevnConnectError` and its `code`: `access_denied`, `not_found`,
  `already_linked`, `unsupported`, `failed`, `invalid_session`, `popup_blocked`, `timeout` or `aborted`.

## Layout

| File                 | Contents                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/key.ts`         | `DeveloperKey`: load, generate, sign as DER base64, fingerprint. `PublicKeys`: parse SPKI and verify. `Signatures`: wire-format check and P1363 → DER |
| `src/payload.ts`     | `AuthorizationPayload.decode`, `IntentRefused`                                                                                                        |
| `src/verify.ts`      | `IntentVerifier`: login, approval, debit, intent, wallet transfer, sub account, move, quote, escrow                                                   |
| `src/operation.ts`   | `UserOperation`: v0.6 hash, `executeBatch` and `transfer` codecs, the debit operation check. `Abi`: words and selectors                               |
| `src/http.ts`        | `Http` (429 / `Retry-After`), `Session` (challenge → token → refresh), `HevnApiError`, `pollUntil`                                                    |
| `src/client.ts`      | `Hevn`: `actingAs`, `confirmUntilSettled`, the `payouts` / `swaps` / `escrow` flows, and thin wrappers for every other `/dapi/v1` route               |
| `src/intents.ts`     | Wire types: `Payout`, `Swap`, `EscrowActionResult`, `Approval`, `Debit`, `Intent`, `WalletTransfer`, `ClientAccount`, `Rail`, `Payin`, `Expected*`    |
| `src/environment.ts` | `sandbox` / `production`: API base URL, chain id, Privy app id, and USDC / EURC / RD on Base                                                          |
| `src/browser.ts`     | `HevnConnect`: the HEVN sign-in window for linking an account, approving its payouts and verifying its holder in the browser                          |

## Examples and tests

Every example is a short script for one realistic job. All of them run as e2e tests, except the three that need
a funded wallet of your own or a route the sandbox may not offer (`external-account-payout.ts`,
`external-account-payin.ts` and `external-account-bank.ts`) and the `sub-account*.ts` ones.

| Example                                                                     | What it does                                                                                                                                                                                                                 | Docs                                                                                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `login.ts`                                                                  | Opens a session with the developer key and lists your clients                                                                                                                                                                | [Sessions](https://github.com/hevn-inc/docs/blob/main/whitelabel/sessions.mdx)                                   |
| `onboard.ts <cl> [phone] [paper.pdf]`                                       | Writes the KYB document (company, people, papers), files the application, approves it as the sandbox reviewer and polls its status                                                                                           | [Onboard a client](https://github.com/hevn-inc/docs/blob/main/whitelabel/onboarding.mdx)                         |
| `kyb-rfi.ts <cl> [paper.pdf]`                                               | After onboarding: the (sandbox) reviewer sends it back with a stale paper and an unreadable value; the client replaces the paper, writes the value onto the upload by hand, completes again and the next attempt is approved | [Onboard a client](https://github.com/hevn-inc/docs/blob/main/whitelabel/onboarding.mdx)                         |
| `open-rail.ts <cl> [product]`                                               | Reads a region product (`eu`, `us`, …), requests its virtual account in the client's name, prints what it still waits on or its account details                                                                              | [Virtual accounts](https://github.com/hevn-inc/docs/blob/main/whitelabel/virtual-accounts.mdx)                   |
| `payin.ts <cl> [amount] [currency] [method]`                                | Quotes a deposit, prints the payer's instructions, settles it (sandbox) and waits for the credit                                                                                                                             | [Payins](https://github.com/hevn-inc/docs/blob/main/whitelabel/payins.mdx)                                       |
| `sandbox-wire.ts <cl> [amount]`                                             | An unsolicited wire to the client's account details, played by the sandbox                                                                                                                                                   | [Sandbox](https://github.com/hevn-inc/docs/blob/main/whitelabel/sandbox.mdx)                                     |
| `sandbox-transfer.ts <cl_a> <cl_b> [amount]`                                | A faucet credit to A, then an on-chain payout A → B                                                                                                                                                                          | [Quickstart](https://github.com/hevn-inc/docs/blob/main/whitelabel/quickstart.mdx)                               |
| `payout.ts <cl> <ct> <amount> [0xrecipient]`                                | Pays a saved contact, checking the debit before signing                                                                                                                                                                      | [Payouts](https://github.com/hevn-inc/docs/blob/main/whitelabel/payouts.mdx)                                     |
| `bank-payout.ts <cl> [amount] [settled\|refunded\|failed]`                  | Saves a SEPA beneficiary, prices it, pays it, and moves the partner side (sandbox)                                                                                                                                           | [Payouts](https://github.com/hevn-inc/docs/blob/main/whitelabel/payouts.mdx)                                     |
| `payroll.ts <cl> <run-id> [amount]`                                         | Pays two contractors with keys derived from the run, so re-driving a run never pays twice                                                                                                                                    | [What you can build](https://github.com/hevn-inc/docs/blob/main/whitelabel/use-cases.mdx)                        |
| `ledger.ts <cl> [since] [out dir]`                                          | Walks the ledger with a cursor, totals it, exports CSV, a receipt and a statement                                                                                                                                            | [Balances and transactions](https://github.com/hevn-inc/docs/blob/main/whitelabel/balances-and-transactions.mdx) |
| `escrow.ts <cl_buyer> <cl_seller> <amount>`                                 | Opens a deal, authorizes and captures it                                                                                                                                                                                     | [Escrow](https://github.com/hevn-inc/docs/blob/main/whitelabel/escrow.mdx)                                       |
| `escrow-partial.ts <cl_buyer> <cl_seller> <held> <shipped>`                 | Captures what shipped and voids the rest back to the buyer                                                                                                                                                                   | [Escrow actions](https://github.com/hevn-inc/docs/blob/main/whitelabel/escrow-actions.mdx)                       |
| `escrow-refund.ts <cl_buyer> <cl_seller> <amount>`                          | Charges the buyer, then refunds from your own wallet                                                                                                                                                                         | [Escrow actions](https://github.com/hevn-inc/docs/blob/main/whitelabel/escrow-actions.mdx)                       |
| `swap.ts <cl> [from] [to] [amount]`                                         | Previews and books a swap between the client's own accounts; refused in the sandbox                                                                                                                                          | [Swaps](https://github.com/hevn-inc/docs/blob/main/whitelabel/swaps.mdx)                                         |
| `arb-account.ts <cl> [amount]`                                              | Reads the `USDC_ARB` account (USDC on Arbitrum, on by default, at the client's own wallet address), where to deposit to it, its ledger rows, and the refusal to spend from it                                                | [Balances and transactions](https://github.com/hevn-inc/docs/blob/main/whitelabel/balances-and-transactions.mdx) |
| `external-account.ts <cl> <address> [chain] [label] [keep\|archive]`        | Registers an address the client holds as an external account, lists the client's accounts with their USDC balances, and optionally archives it                                                                               | [Clients](https://github.com/hevn-inc/docs/blob/main/whitelabel/clients.mdx)                                     |
| `external-account-payout.ts <cl> <acc> <ct> <amount>`                       | Books a payout funded by an external account, checks and prints the transfer its wallet must send, and waits for the payout to move on                                                                                       | [Payouts](https://github.com/hevn-inc/docs/blob/main/whitelabel/payouts.mdx)                                     |
| `external-account-payin.ts <cl> <acc> <refund> [amount] [chain] [currency]` | Quotes an on-chain payin delivered to an external account, with the refund address, and prints the deposit instructions                                                                                                      | [Payins](https://github.com/hevn-inc/docs/blob/main/whitelabel/payins.mdx)                                       |
| `external-account-bank.ts <cl> <acc> [product]`                             | Requests bank details that deliver deposits to an external account, reads them back by `accountId` and lists the account's ledger rows                                                                                       | [Virtual accounts](https://github.com/hevn-inc/docs/blob/main/whitelabel/virtual-accounts.mdx)                   |
| `sub-account.ts <cl> <label> [label …]`                                     | Opens one sub account per label (one per end customer), lists the client's accounts of both kinds and prints the balance entry of each sub account                                                                           | [Clients](https://github.com/hevn-inc/docs/blob/main/whitelabel/clients.mdx)                                     |
| `sub-account-bank.ts <cl> <label> [product]`                                | Gives a customer a wallet address and bank details of their own: opens the sub account, requests bank details on it, quotes an on-chain payin to it and lists its ledger                                                     | [Virtual accounts](https://github.com/hevn-inc/docs/blob/main/whitelabel/virtual-accounts.mdx)                   |
| `sub-account-payout.ts <cl> <acc> <ct> <amount> [0xrecipient]`              | Pays a saved contact from a sub account, co-signing the debit with the developer key                                                                                                                                         | [Payouts](https://github.com/hevn-inc/docs/blob/main/whitelabel/payouts.mdx)                                     |
| `sub-account-move.ts <cl> <acc> <amount> [acc]`                             | Moves money from a sub account to the client's wallet and back, and to another sub account                                                                                                                                   | [Swaps](https://github.com/hevn-inc/docs/blob/main/whitelabel/swaps.mdx)                                         |
| `sub-account-rd.ts <cl> <label> [amount]`                                   | Opens a sub account that holds RD, requests bank details that settle in RD and moves RD into it from the wallet                                                                                                              | [Swaps](https://github.com/hevn-inc/docs/blob/main/whitelabel/swaps.mdx)                                         |

```bash
export HEVN_KEY_PEM=./hevn-sandbox.pem HEVN_EMAIL=integrator@example.com   # HEVN_ENV=production for prod
# HEVN_API_URL=http://localhost:8010/dapi/v1 HEVN_PRIVY_APP_ID=<its Privy app> point everything at a local backend
node examples/onboard.ts cl_7YQ2Kf3mN8 +13125550142
node examples/open-rail.ts cl_7YQ2Kf3mN8 eu

npm test
npm run typecheck
npm run format                               # prettier; format:check in CI
npm run test:e2e                             # runs every example against the live sandbox
```

`npm run test:e2e` runs the examples as they are, as child processes, and checks balances through the
SDK afterwards. The harness lives in `_tests/e2e/harness.ts`. It reads `HEVN_EMAIL` and `HEVN_KEY_PEM`
from the environment or `./.env`, and `HEVN_KEY_PEM` there may also hold the PEM inline. It reuses the
first four ready clients of `GET /clients` instead of creating any: the first two for the wallet flows
(`examples.e2e.ts`), the third as a company and the fourth as its supplier (`business.e2e.ts`). Amounts stay
inside the sandbox limits: at most 1 per payout or escrow, at most 1 per payin credit, and a faucet that only
tops up a wallet holding less than 1. The company is funded by its own payins, so the faucet is never asked for it.

The payload and hash vectors in `_tests/fixtures.ts` come from HEVN's own server-side encoder, so a
change on either side shows up as a failing test.
