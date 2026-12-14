import { randomUUID } from 'node:crypto';

import { pollUntil } from '../../src/index.ts';
import { Example } from '../env.ts';

const [name, email, accountType = 'business'] = process.argv.slice(2);
if (!name || !email) Example.usage('node examples/clients/create.ts <legal name> <email> [business|personal]');

const hevn = Example.hevn();

await Example.run(async () => {
  const created = await hevn.clients.create(
    { name, email, accountType: accountType === 'personal' ? 'personal' : 'business' },
    { idempotencyKey: `example-client-${randomUUID()}` },
  );
  console.log('client', created.id, created.status);
  const ready = await pollUntil(
    () => hevn.clients.get(created.id),
    (client) => client.status !== 'provisioning',
    { deadlineMs: 120_000 },
  );
  console.log('client', ready.id, ready.status, ready.baseSmartWallet ?? '', ready.failure ?? '');
});
