import { type WalletToken } from '../../src/index.ts';
import { Example } from '../env.ts';

const [fromToken = 'USDC', toToken = 'EURC', amount = '1'] = process.argv.slice(2);
const hevn = Example.hevn();

await Example.run(async () => {
  const input = { from: 'hevn' as const, to: 'hevn' as const, fromToken: fromToken as WalletToken, toToken: toToken as WalletToken, amount: Number(amount) };
  const priced = await hevn.own.swaps.quote(input);
  console.log(
    'swap quote',
    `${priced.fromAmount} ${priced.fromCurrency} -> ${priced.toAmount} ${priced.toCurrency}`,
    'min',
    priced.minToAmount,
    'solver',
    priced.solver,
  );
  const { quote, receipt } = await hevn.own.swaps.send(input, { quote: { minToAmount: priced.minToAmount ?? priced.toAmount } });
  console.log('swap', quote.quoteId, receipt.status);
});
