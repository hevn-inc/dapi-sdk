import { readFile } from 'node:fs/promises';

import { pollUntil } from '../../src/index.ts';
import { Example } from '../env.ts';

const [ref, paper] = process.argv.slice(2);
if (!ref) Example.usage('node examples/common/onboard.ts <own|cl_…> [paper.pdf]');

const hevn = Example.hevn();
const account = Example.account(hevn, ref);

interface Questionnaire {
  rootEntityId: string;
  kybStatus: string;
  isReadyForSubmission: boolean;
  missingFields: string[];
  requiredDocuments: string[];
}

await Example.run(async () => {
  const written = await account.kyb.update<Questionnaire>({
    company: {
      legalName: 'Northwind Trading Ltd',
      country: 'GB',
      registrationNumber: '12345678',
      address: { streetAddress: '1 Example Street', city: 'London', zip: 'EC1A 1AA', country: 'GB' },
    },
  });
  console.log('kyb', written.kybStatus, 'missing', written.missingFields, 'documents', written.requiredDocuments);

  if (paper) {
    const base64 = (await readFile(paper)).toString('base64');
    for (const slot of written.requiredDocuments) {
      await account.kyb.upload({ entityId: written.rootEntityId, slot, base64, name: `${slot}.pdf` });
      console.log('uploaded', slot);
    }
  }

  const ready = await account.kyb.read<Questionnaire>();
  if (!ready.isReadyForSubmission) {
    console.log('not ready yet, still missing', ready.missingFields);
    return;
  }
  console.log('submitted', await account.kyb.submit());
  if (hevn.environment.name === 'sandbox') {
    await account.sandbox.kybStatus({ status: 'approved' });
    const decided = await pollUntil(
      () => account.kyb.read<Questionnaire>(),
      (kyb) => kyb.kybStatus === 'approved' || kyb.kybStatus === 'rejected',
      { deadlineMs: 60_000 },
    );
    console.log('decided', decided.kybStatus);
  }
});
