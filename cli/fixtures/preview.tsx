import { render } from 'ink';

import { App } from '../src/app.tsx';
import { Terminal } from '../src/terminal.ts';
import { DemoBackend } from './demo.ts';

const args = process.argv.slice(2);
const { desk } = DemoBackend.desk({ production: args.includes('--production'), delayMs: 300, readsToSettle: 3 });
const app = render(<App desk={desk} capabilities={Terminal.detect(process.env, args)} />, { alternateScreen: true, exitOnCtrlC: false });
await app.waitUntilExit();
for (const line of desk.farewell()) console.error(line);
