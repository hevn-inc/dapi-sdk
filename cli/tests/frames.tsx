import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Stage } from './stage.tsx';

export class Frames {
  static async capture(directory: string): Promise<string[]> {
    mkdirSync(directory, { recursive: true });
    const written: string[] = [];
    const save = (name: string, stage: Stage) => {
      const path = join(directory, `${name}.txt`);
      writeFileSync(path, `${stage.frame()}\n`);
      written.push(path);
    };
    const { enter, down, escape } = Stage.KEYS;

    const home = await Stage.open();
    save('01-home', home);
    await home.press('/');
    await home.type('se');
    save('02-palette', home);
    await home.press(escape, '?');
    save('03-keymap', home);
    home.close();

    const accounts = await Stage.open({ start: { section: 'accounts' } });
    save('04-accounts', accounts);
    await accounts.press(down, down, down, enter);
    await accounts.wait(150);
    save('05-account-detail', accounts);
    accounts.close();

    const send = await Stage.open({ start: { section: 'send' } });
    save('06-send-source', send);
    await send.press(down, down, down, enter);
    save('07-send-recipient', send);
    await send.press(down, down, enter);
    await send.type('4200.5');
    save('08-send-amount', send);
    await send.press(enter, enter, enter);
    await send.wait(200);
    save('09-send-review', send);
    await send.press(enter);
    save('10-signing-modal', send);
    await send.press(enter);
    await send.wait(200);
    save('11-receipt', send);
    send.close();

    const unknown = await Stage.open({ start: { section: 'send' }, prepare: (backend) => backend.script.confirms.push('drop') });
    await unknown.toSigning([enter, down, down], '25');
    await unknown.press(enter);
    await unknown.wait(200);
    save('11b-receipt-outcome-unknown', unknown);
    unknown.close();

    const banked = await Stage.open({ start: { section: 'send', intent: 'acc_inv1042' } });
    await banked.toSigning([down, down], '40', [enter, enter]);
    save('11c-signing-modal-sub-account-bank', banked);
    banked.close();

    const bankless = await Stage.open({ start: { section: 'send', intent: 'acc_inv2077' } });
    await bankless.press(down, down, enter);
    await bankless.type('40');
    await bankless.press(enter, enter, enter);
    await bankless.wait(200);
    save('11d-send-sub-account-without-bank', bankless);
    bankless.close();

    const unverified = await Stage.open({ start: { section: 'deposit', intent: 'USDC' }, demo: { unverified: true } });
    await unverified.wait(150);
    save('16-deposit-unverified-sandbox', unverified);
    unverified.close();

    const slow = await Stage.open({ start: { section: 'send' }, demo: { readsToSettle: 50 } });
    await slow.toSigning([enter, down, down], '25');
    await slow.press(enter);
    await slow.wait(250);
    save('11e-receipt-submitted-still-settling', slow);
    slow.close();

    const quitting = await Stage.open({ start: { section: 'send' }, prepare: (backend) => backend.script.confirms.push('drop') });
    await quitting.toSigning([enter, down, down], '25');
    await quitting.press(enter);
    await quitting.wait(250);
    await quitting.press('q');
    save('11f-quit-with-unresolved-payment', quitting);
    quitting.close();

    const production = await Stage.open({ demo: { production: true } });
    save('12-home-production', production);
    await production.press('3');
    await production.wait(150);
    await production.toSigning([enter, down, down, down, down], '4200.5', [enter, enter]);
    await production.wait(100);
    save('12b-signing-modal-production', production);
    production.close();

    const compact = await Stage.open({ columns: 88, rows: 30 });
    save('13-home-compact-88x30', compact);
    compact.close();

    const ascii = await Stage.open({ capabilities: { unicode: false, color: false } });
    save('14-home-ascii', ascii);
    ascii.close();

    for (const section of ['recipients', 'deposit', 'activity', 'sandbox', 'status']) {
      const stage = await Stage.open({ start: { section } });
      await stage.wait(150);
      save(`15-${section}`, stage);
      stage.close();
    }
    return written;
  }
}

const target = process.argv[2];
if (!target) {
  console.error('usage: npm run frames -- <directory>');
  process.exit(1);
}
for (const path of await Frames.capture(target)) console.log(path);
