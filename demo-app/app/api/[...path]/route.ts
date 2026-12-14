import { randomUUID } from 'node:crypto';

import type { RailProduct } from '@hevn/dapi-sdk';

import { config } from '../config';
import { pendingLink, session } from '../cookies';
import { SandboxKyb } from '../kyb';
import { Refusal, Router } from '../router';
import { Views, type KybReply } from '../views';

export const maxDuration = 60;

const router = new Router()
  // Sign in with HEVN: start a link session, then trade the code the popup returns for the client it belongs to.
  .post('auth/session', async (exchange) => {
    const link = await exchange.partner.connect.session({ action: 'link', redirectUri: config.redirectUri });
    exchange.set(pendingLink, { state: link.state });
    return { url: link.url };
  })
  .post('auth/link', async (exchange) => {
    const started = exchange.read(pendingLink);
    exchange.set(pendingLink, null);
    if (!started || started.state !== exchange.body.state) throw new Refusal(400, 'state_mismatch', 'This sign-in was not started in this browser.');
    const client = await exchange.partner.connect.link(exchange.body.code);
    exchange.set(session, { clientId: client.id });
    return { signedIn: true };
  })
  .post('auth/logout', async (exchange) => {
    exchange.set(session, null);
    return { signedIn: false };
  })

  .get('me', async ({ client }) => Views.me(await client.profile(), client.hevn.environment.name))
  .get('balance', async ({ client }) => Views.balance(await client.balance(), client.clientId))
  .get('transactions', ({ client }) => client.transactions.list({ limit: 15 }))
  .post('deposit', ({ client, body }) => client.sandbox.deposit({ amount: body.amount, token: 'USDC' }, { idempotencyKey: randomUUID() }))

  .get('kyb', async ({ client }) => Views.kyb(await client.kyb.read<KybReply>()))
  .post('kyb/run', async ({ client }) => Views.kyb(await new SandboxKyb(client).pass()))

  .get('banks', async ({ client }) => Views.rails(await client.banks.list()))
  .post('banks/:product', ({ client, params }) => client.banks.open({ product: params.product as RailProduct }))

  // A payout to a wallet: save the address as a contact, book the payout, and hand back a session the visitor signs in HEVN.
  .post('payouts', async ({ client, body }) => {
    const name = `Wallet ${body.address.slice(0, 6)}…${body.address.slice(-4)}`;
    const contact = await client.contacts.create({ name, crypto: { chain: 'base', token: 'USDC', address: body.address } });
    const { quote } = await client.payouts.book({ contactId: contact.id, amount: Number(body.amount) });
    const signing = await client.payouts.signSession(quote.quoteId, config.redirectUri);
    return { payout: Views.booked(quote, body.address, name), url: signing.url };
  })
  .get('payouts/:id', async ({ client, params }) => Views.transfer(await client.payouts.status(params.id)));

export const GET = router.handle;
export const POST = router.handle;
