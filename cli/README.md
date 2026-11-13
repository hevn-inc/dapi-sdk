# HEVN in the terminal

A full-screen terminal app for your own HEVN account, built on [`@hevn/dapi-sdk`](../README.md): balances,
sub accounts, payments, recipients, deposits and activity, with every payment checked by the SDK before
your developer key signs it.

It covers the account the developer key belongs to. It does not onboard companies, submit verification,
or act for your customers.

## Run

```bash
cd cli
npm install
export HEVN_KEY_PEM=./hevn-sandbox.pem HEVN_EMAIL=you@example.com
npm start                          # or: npx hevn, after npm link
npm start -- --env-file ../.env    # read the variables from a file you name
```

Node 22.18 or newer. The app is TypeScript with JSX, which Node's built-in type stripping does not cover,
so `bin/hevn.mjs` registers [`tsx`](https://tsx.is) and loads the sources directly; there is no build step.

### See it without a key

```bash
npm run preview                 # the whole app on a built-in demo account, no key and no network
npm run preview -- --production # the same with the production look
npm run frames -- ./frames      # plain-text dumps of the main screens at 120x36
```

The preview runs the real SDK client against an in-memory API, so signing there goes through the same
verification as in production.

## Environment

| Variable         | Meaning                                                                                |
| ---------------- | -------------------------------------------------------------------------------------- |
| `HEVN_KEY_PEM`   | Developer key: the PEM itself or a path to its file. Never written to disk or printed. |
| `HEVN_EMAIL`     | Email of the account the key belongs to.                                               |
| `HEVN_ENV`       | `sandbox` (default) or `production`. Any other value stops the app before it starts.   |
| `HEVN_API_URL`   | Optional: another deployment of the API.                                               |
| `NO_COLOR`       | Turns colors off.                                                                      |
| `HEVN_NO_MOTION` | Turns the splash and animations off, same as `--no-motion`.                            |
| `HEVN_ASCII`     | Forces ASCII borders and glyphs. Chosen automatically when the locale is not UTF-8.    |

Variables come from the process environment. An env file is read only when you name it with
`--env-file <path>`; nothing is loaded from the working directory on its own. Values already set in the
environment win.

The header always shows where you are: the API host, then a calm `sandbox` mark or a red
`PRODUCTION · REAL MONEY` banner. The production API host counts as production whatever `HEVN_ENV` says, and
a `custom` mark appears when `HEVN_API_URL` or the signing app id is overridden.

## Sections

| Key | Section    | What it does                                                                                                                   |
| --- | ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `1` | Home       | Total balance, balances by token, account cards, recent activity and a flow chart built from your transactions.                |
| `2` | Accounts   | Main account and sub accounts. `Enter` opens one: address (`c` copies it), bank details, recent activity. `n` opens a new one. |
| `3` | Send       | Wizard: source, recipient, amount, review, sign, receipt. Pays a recipient, moves between accounts or swaps tokens.            |
| `4` | Recipients | Saved bank accounts and crypto addresses. `n` adds one.                                                                        |
| `5` | Deposit    | Address and bank details of an account. `b` requests bank details, `p` prices an incoming transfer.                            |
| `6` | Activity   | Transactions. `f` searches, `i` shows incoming only, `n` loads more, `e` exports a CSV into the working directory.             |
| `7` | Sandbox    | Sandbox only: faucet, a simulated incoming bank transfer, and verifying your own account.                                      |

## Commands

`/` or `Ctrl+K` opens the command palette; type to filter, `Enter` to run.

| Command       | Does                                               |
| ------------- | -------------------------------------------------- |
| `/home`       | Home dashboard                                     |
| `/accounts`   | Accounts                                           |
| `/send`       | Send wizard: pay a recipient, move or swap         |
| `/recipients` | Recipients                                         |
| `/deposit`    | Deposit details and incoming transfers             |
| `/activity`   | Transactions, search and export                    |
| `/sandbox`    | Sandbox tools (sandbox only)                       |
| `/status`     | Account profile and verification status, read only |
| `/open`       | Open a sub account (label, then USDC or RD)        |
| `/recipient`  | Add a recipient                                    |
| `/verify`     | Sandbox: verify your own account                   |
| `/faucet`     | Sandbox: credit test tokens                        |
| `/wire`       | Sandbox: play an incoming bank transfer            |
| `/keys`       | Keyboard shortcuts                                 |
| `/quit`       | Leave the app                                      |

Keys: digits, `Tab` / `Shift+Tab` and `←` `→` switch sections, `↑` `↓` move in lists, `Enter` continues,
`Esc` goes back one step, `r` refreshes or retries, `?` shows the keymap, `q` quits.

## What happens when you sign

Money can leave from the main account (USDC, EURC, RD, USDC on Arbitrum) or from a sub account. The signing
prompt shows the source account and its address, the destination in full (address, or IBAN / account number
and the recipient id), the amount and token, the fee ceiling and the minimum received. `Esc` cancels and
nothing is sent. In the sandbox `Enter` signs, half a second after the prompt opens; in production you press
`y`, or type the amount when an exact debit cannot be guaranteed.

Signing goes through `own.payouts.send` and `own.swaps.send` of the SDK with an expectation built from what
you typed and what the prompt showed:

- **An exact debit** is the only accepted answer for a payment from a sub account, a move between your
  accounts and a payment to a Base address in the same token. The SDK checks the operation it signs: exactly
  the typed amount of the source token, from the source address, to the address shown. Anything else is
  refused and nothing is signed.
- **Other payments from the main account** (a bank payout, a swap, another network) may be answered with an
  order bound to your main account. The SDK then checks that the order is bound to your wallet and that the
  quote matches the typed amount, the fee ceiling and the minimum received shown. The amount is as quoted by
  HEVN and is not re-derived from what is signed. The prompt says so, and the receipt shows how the payment
  was signed.
- A bank payout that cannot be priced beforehand is not offered for signing.
- A bank payout from a sub account goes through a bank account opened on that same sub account, and the app
  sends its `bnk_` id. With one such account it is used, with several you pick, and it is shown in the review
  and in the prompt as "Paid through". With none, the wizard stops before the review and offers to request
  bank details for that sub account in Deposit. A payout from the main account never carries a sub account's
  bank; without a matching bank account of its own it lets HEVN pick by the recipient's currency. On-chain
  payouts and moves need no bank account.
- A payment HEVN completes without asking for a signature is labelled "sent without a signature", and its
  booked terms are compared with what you approved.

Every action that changes something carries one idempotency key, created when the order is built and kept
with it. If the app refuses to sign, or the request is rejected before signing, nothing was sent and `r`
retries with the same key. If a signature was posted and no final answer came back, the receipt says the
outcome is unknown: the only choices are `r` (retry with the same key, which cannot pay twice) and `a`
(check Activity), and the order with its key stays in the Send section until it resolves.

## Verifying a sandbox account

A new sandbox account is unverified, so requested bank details stay `Preparing` and name verification as what
they wait on. In the sandbox you can approve your own account: Sandbox, then "Verify this account", or `/verify`.
The requested bank details then open. In production HEVN verifies the account, and this action does not exist.

## Layout

| Path               | Contents                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `src/desk.ts`      | The layer over the SDK: listings, pricing, expectations for signing, failure classes      |
| `src/app.tsx`      | The shell: header, navigation rail, main pane, palette, keymap, toast, command bar        |
| `src/shell.ts`     | Shell context and the `useKeymap` hook that binds keys and shows their hints              |
| `src/ui.tsx`       | Palette and primitives: Card, Pill, KeyHint, Table, Modal, Skeleton, BigNumber, Sparkline |
| `src/controls.tsx` | Text input, select, form, loader and the guarded action hook                              |
| `src/commands.ts`  | Sections and palette commands                                                             |
| `src/launch.tsx`   | Arguments, environment checks and start-up                                                |
| `src/screens/`     | One file per section                                                                      |
| `src/money.ts`     | Decimal-string money helpers, flow chart series, formatting                               |
| `fixtures/`        | An in-memory API behind a real SDK client, for `npm run preview` and the tests            |
| `tests/`           | Screen tests with `ink-testing-library`; signing runs the SDK's real verification         |

```bash
npm run typecheck
npm test
```
