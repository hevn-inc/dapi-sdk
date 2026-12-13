import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { pollUntil, type ClientHandle } from '@hevn/dapi-sdk';

interface Kyb {
  rootEntityId: string;
  kybStatus: string;
  missingFields?: string[];
  requiredDocuments?: string[];
  isReadyForSubmission?: boolean;
}

/** Sandbox only: files KYB for a sample company and approves it as the reviewer would. */
export class SandboxKyb {
  private static readonly PAPER = resolve(process.cwd(), '..', 'examples/papers/sample.pdf');
  private static readonly PHONE = '+13125550142';
  private static readonly DECIDED = new Set(['approved', 'rejected']);

  constructor(private readonly client: ClientHandle) {}

  async pass(): Promise<Kyb> {
    const before = await this.client.kyb.read<Kyb>();
    if (before.kybStatus === 'approved') return before;
    if (before.kybStatus !== 'pending') {
      const readiness = await this.file();
      if (!readiness.isReadyForSubmission) return readiness;
      await this.client.kyb.submit();
    }
    await this.client.sandbox.kybStatus({ status: 'approved' });
    return pollUntil(
      () => this.client.kyb.read<Kyb>(),
      (kyb) => SandboxKyb.DECIDED.has(kyb.kybStatus),
      { deadlineMs: 30_000 },
    );
  }

  private async file(): Promise<Kyb> {
    const written = await this.client.kyb.update<Kyb>({
      company: {
        legalName: 'Acme Fasteners LLC',
        country: 'US',
        registrationNumber: 'IL-7781234',
        taxId: '88-1234567',
        taxIdCountry: 'US',
        phone: SandboxKyb.PHONE,
        description: 'Wholesale and retail distribution of industrial fasteners.',
        address: { streetAddress: '401 N Michigan Ave', city: 'Chicago', state: 'US-IL', zip: '60601', country: 'US' },
      },
    });
    const base64 = (await readFile(SandboxKyb.PAPER)).toString('base64');
    for (const slot of written.requiredDocuments ?? []) {
      await this.client.kyb.upload({ entityId: written.rootEntityId, slot, base64, name: `${slot}.pdf` });
    }
    return this.client.kyb.read<Kyb>();
  }
}
