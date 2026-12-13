import { pollUntil } from '../../src/index.ts';
import { Example } from '../env.ts';

const [contactId, amount] = process.argv.slice(2);
if (!contactId || !amount) Example.usage('node examples/own-account/approval.ts <contactId> <amount>');

const hevn = Example.hevn();
const { own } = hevn;

await Example.run(async () => {
  const request = await own.approvals.request(
    { contactId, amount: Number(amount), memo: 'example approval' },
    { idempotencyKey: `example-approval-${contactId}-${amount}` },
  );
  console.log('transfer request', request.id, request.status, 'approve at', request.approvalUrl ?? 'the HEVN app');
  if (!request.id) return;
  const decided = await pollUntil(
    () => own.approvals.get(request.id!),
    (proposal) => ['executed', 'rejected', 'failed', 'canceled'].includes(proposal.status),
    { deadlineMs: 15 * 60_000, firstMs: 10_000, capMs: 30_000 },
  );
  console.log('transfer request', decided.id, decided.status);
});
