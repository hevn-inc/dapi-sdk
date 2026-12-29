# HEVN in the terminal

A full-screen terminal app for your own HEVN account, built on [`@hevn/dapi-sdk`](../README.md): balances,
sub accounts, payments, recipients, deposits and activity, with every payment checked by the SDK before
your signing key signs it.

It covers the account the API key belongs to, or the one `HEVN_ACCOUNT` names. It does not onboard
companies, submit verification, or act for your customers.

## Run

```bash
cd cli
npm install
export HEVN_API_KEY=hk_sandbox_… HEVN_SIGNING_KEY_PEM=./hevn-sandbox.pem
npm start                          # or: npx hevn, after npm link
npm start -- --env-file ../.env    # read the variables from a file you name; unknown options stop the app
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

| Variable               | Meaning                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| `HEVN_API_KEY`         | API key, sent as a bearer token. Required. Never written to disk or printed.                            |
| `HEVN_SIGNING_KEY_PEM` | Signing key: the PEM itself or a path to its file. Needed only to send money. Never written or printed. |
| `HEVN_ACCOUNT`         | Optional: the account UUID or `cl_…` id the key acts for, sent as `X-Hevn-Account`.                     |
| `HEVN_ENV`             | `sandbox` (default) or `production`. Any other value stops the app before it starts.                    |
| `HEVN_API_URL`         | Optional: another deployment of the API, ending in `/api/v1`.                                           |
| `NO_COLOR`             | Turns colors off.                                                                                       |
| `HEVN_NO_MOTION`       | Turns the splash and animations off, same as `--no-motion`.                                             |
| `HEVN_ASCII`           | Forces ASCII borders and glyphs. Chosen automatically when the locale is not UTF-8.                     |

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

Money can leave from the main account (USDC, EURC, RD) or from a sub account. The signing
prompt shows the source account and its address, the destination in full (address, or IBAN / account number
and the recipient id), the amount and token, the fee and what the recipient gets. `Esc` cancels and
nothing is sent. In the sandbox `Enter` signs, half a second after the prompt opens; in production you press
`y`, or type the amount when an exact debit cannot be guaranteed.

Signing goes through the SDK (`own.payouts.quote`, `submit` and `fund`, `own.swaps.book` and `fund`) with an expectation built from what
you typed and what the prompt showed:

- **An exact debit** is the only accepted answer for a payment from a sub account, a move between your
  accounts and a payment to a Base address in the same token. The SDK checks the operation it signs: exactly
  the typed amount of the source token, from the source address, to the address shown. Anything else is
  refused and nothing is signed.
- **Other payments from the main account** (a bank payout, a swap, another network) may be answered with an
  order bound to your main account. The SDK then checks that the order is bound to your wallet and that the
  quote matches the typed amount. The amount is as quoted by
  HEVN and is not re-derived from what is signed. The prompt says so, and the receipt shows how the payment
  was signed.
- A payout is priced with a real quote before the review, and that same quote is what gets submitted after you
  confirm. A payout that cannot be quoted is not offered for signing.
- A payout to a bank recipient always goes through a bank account of the account that pays, and the app sends
  its `bnk_` id. From a sub account it is a bank account opened on that sub account; from the main account it is
  the one the recipient's payment options name for the balance that pays (`sourceAccounts`). With one it is used,
  with several you pick, and it is shown in the review and in the prompt as "Paid through". With none, the wizard
  stops before the review and offers to request bank details for that account in Deposit. On-chain payouts and
  moves need no bank account. A bank account with its own USD or EUR balance is listed under the main USDC account.
- A payout quote for another amount or currency than you asked for is refused before anything is submitted or
  signed. Its fee and the amount received are HEVN's price: you confirm them on the review, and nothing compares
  them with a second price. When the bank may still change the amount received, the review says "about".
  A currency conversion fee is inside the rate: the review names it next to the fee when HEVN states it.
- When your account needs a second approver, HEVN files the payment as a transfer request instead of asking
  for a signature. The receipt says "not signed: filed as a transfer request", and a person approves it in the
  HEVN app.

Every order carries one request key, created when the order is built and kept with it. The app books the quote
once per order and keeps it; a retry signs that same quote again, and HEVN never pays one quote twice.

- If the app refuses to sign, or the request is rejected before any signature was posted, the receipt says
  "nothing was signed"; `r` retries the same quote and `Esc` goes back to the review. When the quote of a swap
  or a move expired, `r` books a fresh one. An expired payout offers `p` instead, which prices it again and
  shows a new review, and `Esc` goes back to the recipient. A price is valid for about two minutes.
- Once a signature was posted for an order, the order is remembered for the session. If no final answer comes
  back, the receipt says the outcome is unknown, and it stays so through any later failure: the only choices
  are `r` (retry the same quote, which cannot pay twice) and `a` (check Activity). A retry that finds the
  payment already made shows its real status, marked "signed in an earlier attempt".
- An accepted payment that settles slowly is shown as "Submitted, still settling" and followed until it
  settles or fails.
- An unresolved order survives leaving the Send section and resizing the terminal below the minimum. Quitting
  with one open asks for confirmation, and on exit the payment, its request key and a reminder to check
  Activity are printed to the terminal.

Amounts take digits and a dot. A comma is never accepted, typed or pasted, and the field says so.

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
