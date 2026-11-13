import type { ComponentType } from 'react';

import { AccountsScreen } from './screens/accounts.tsx';
import { ActivityScreen } from './screens/activity.tsx';
import { DepositScreen } from './screens/deposit.tsx';
import { HomeScreen } from './screens/home.tsx';
import { RecipientsScreen } from './screens/recipients.tsx';
import { SandboxScreen } from './screens/sandbox.tsx';
import { SendScreen } from './screens/send.tsx';
import { StatusScreen } from './screens/status.tsx';
import type { ScreenProps } from './shell.ts';

export interface Section {
  id: string;
  title: string;
  summary: string;
  screen: ComponentType<ScreenProps>;
  rail: boolean;
  sandboxOnly?: boolean;
}

export interface Command {
  name: string;
  title: string;
  summary: string;
  section?: string;
  intent?: string;
  action?: 'keymap' | 'quit';
  sandboxOnly?: boolean;
}

export class Commands {
  static readonly SECTIONS: Section[] = [
    { id: 'home', title: 'Home', summary: 'Balances, accounts and recent activity', screen: HomeScreen, rail: true },
    { id: 'accounts', title: 'Accounts', summary: 'Main account and sub accounts', screen: AccountsScreen, rail: true },
    { id: 'send', title: 'Send', summary: 'Pay a recipient, move or swap between your accounts', screen: SendScreen, rail: true },
    { id: 'recipients', title: 'Recipients', summary: 'Saved bank accounts and addresses', screen: RecipientsScreen, rail: true },
    { id: 'deposit', title: 'Deposit', summary: 'Address, bank details and incoming transfers', screen: DepositScreen, rail: true },
    { id: 'activity', title: 'Activity', summary: 'Transactions, search and CSV export', screen: ActivityScreen, rail: true },
    { id: 'sandbox', title: 'Sandbox', summary: 'Faucet and simulated bank transfers', screen: SandboxScreen, rail: true, sandboxOnly: true },
    { id: 'status', title: 'Account status', summary: 'Profile and verification, read only', screen: StatusScreen, rail: false },
  ];

  static readonly ACTIONS: Command[] = [
    { name: 'open', title: 'Open a sub account', summary: 'A separate balance with its own address', section: 'accounts', intent: 'new' },
    { name: 'recipient', title: 'Add a recipient', summary: 'Save a bank account or a crypto address', section: 'recipients', intent: 'new' },
    {
      name: 'verify',
      title: 'Verify this account',
      summary: 'Sandbox: approve your own account so bank details open',
      section: 'sandbox',
      intent: 'verify',
      sandboxOnly: true,
    },
    { name: 'faucet', title: 'Sandbox faucet', summary: 'Credit test tokens', section: 'sandbox', intent: 'faucet', sandboxOnly: true },
    { name: 'wire', title: 'Sandbox bank transfer', summary: 'Play an incoming bank transfer', section: 'sandbox', intent: 'wire', sandboxOnly: true },
    { name: 'keys', title: 'Keyboard shortcuts', summary: 'Show the keymap', action: 'keymap' },
    { name: 'quit', title: 'Quit', summary: 'Leave the app', action: 'quit' },
  ];

  static sections(production: boolean): Section[] {
    return Commands.SECTIONS.filter((section) => !(production && section.sandboxOnly));
  }

  static available(production: boolean): Command[] {
    const sections = Commands.sections(production).map(
      (section): Command => ({ name: section.id, title: section.title, summary: section.summary, section: section.id }),
    );
    return [...sections, ...Commands.ACTIONS.filter((command) => !(production && command.sandboxOnly))];
  }

  static search(commands: Command[], query: string): Command[] {
    const text = query.replace(/^\//, '').trim().toLowerCase();
    const rank = (command: Command) =>
      command.name.startsWith(text)
        ? 0
        : command.name.includes(text) || command.title.toLowerCase().includes(text)
          ? 1
          : command.summary.toLowerCase().includes(text)
            ? 2
            : 3;
    return commands.filter((command) => rank(command) < 3).sort((left, right) => rank(left) - rank(right));
  }

  static keymap(sections: number): [string, string][] {
    return [
      [`1-${sections}`, 'jump to a section'],
      ['Tab / Shift+Tab', 'next / previous section'],
      ['← →', 'previous / next section'],
      ['↑ ↓', 'move in a list'],
      ['Enter', 'open, choose or continue'],
      ['Esc', 'go back one step'],
      ['/ or Ctrl+K', 'command palette'],
      ['r', 'refresh, or retry after an error'],
      ['?', 'this keymap'],
      ['q or Ctrl+C', 'quit'],
    ];
  }
}
