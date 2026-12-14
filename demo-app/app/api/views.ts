import type { BankList, PayoutQuote, TransferStatus, User, UserAccountList } from '@hevn/dapi-sdk';

import type { Balance, Kyb, Me, Payout, Rail, RailList } from '@/client/types';

export interface KybReply {
  kybStatus: string;
  missingFields?: string[];
  isReadyForSubmission?: boolean;
}

export class Views {
  static readonly SETTLED = new Set(['confirmed', 'completed']);

  static me(user: User, environment: string): Me {
    return { id: user.id, email: user.email, name: user.name, status: user.verifiedAt ? 'verified' : 'unverified', environment };
  }

  static balance(list: UserAccountList, clientId: string): Balance {
    const wallets = (list.wallets ?? []).filter((wallet) => wallet.walletType === 'base-aa-wallet');
    const accounts = list.accounts.map((row) => {
      const [kind, token = row.assetCode] = row.account.split('/');
      const main = kind === 'base_smart_wallet';
      const usd = main
        ? wallets.filter((wallet) => wallet.balanceByToken[token] !== undefined).reduce((sum, wallet) => sum + wallet.balanceUsd, 0)
        : Number(row.balance);
      return { account: main ? token : (row.label ?? row.id), balance: String(row.balance), usdValue: usd.toFixed(2) };
    });
    const total = accounts.reduce((sum, row) => sum + Number(row.usdValue), 0);
    return { clientId, baseSmartWallet: wallets[0]?.accountId ?? null, accounts, totalUsd: total.toFixed(2) };
  }

  static kyb(reply: KybReply): Kyb {
    return { status: reply.kybStatus, missing: reply.missingFields, ready: reply.isReadyForSubmission };
  }

  static rails(list: BankList): RailList {
    const opened = new Set(list.banks.map((bank) => bank.product));
    const rails = [
      ...list.banks.map((bank) => ({ bank, opened: true })),
      ...list.allOptions.filter((bank) => !opened.has(bank.product)).map((bank) => ({ bank, opened: false })),
    ];
    return {
      rails: rails.map(({ bank, opened }) => ({
        product: bank.product,
        rail: bank.rail,
        currency: bank.currency,
        railCurrency: String(bank.railCurrency ?? bank.currency),
        method: bank.method,
        opened,
        status: opened ? bank.status : null,
        feeBps: Number(bank.feeBps),
        destinationAccount: bank.accountId,
        minimumDeposit: bank.minimumDeposit == null ? null : String(bank.minimumDeposit),
        id: bank.id,
        requisites: bank.requisites as unknown as Rail['requisites'],
        blockers: bank.blockers.map((blocker) => ({
          code: blocker.code,
          field: String(blocker.field ?? ''),
          message: String(blocker.message ?? blocker.code),
        })),
      })),
    };
  }

  static booked(quote: PayoutQuote, address: string, name: string): Payout {
    return {
      id: quote.quoteId,
      status: 'awaitingSignature',
      quote: { fromAmount: String(quote.fromAmount), fromCurrency: quote.fromCurrency, toAmount: String(quote.toAmount), toCurrency: quote.toCurrency },
      contact: { name, address },
    };
  }

  static transfer(status: TransferStatus): Payout {
    return {
      id: status.quoteId,
      status: Views.SETTLED.has(status.status) ? 'settled' : status.status,
      transactionHash: status.destinationTxHash ?? status.originTxHash ?? null,
      quote: {
        fromAmount: String(status.fromAmount),
        fromCurrency: status.fromCurrency,
        toAmount: String(status.toAmount ?? status.fromAmount),
        toCurrency: status.toCurrency ?? status.fromCurrency,
      },
      failure: status.errorMessage ? { code: status.errorMessage } : null,
    };
  }
}
