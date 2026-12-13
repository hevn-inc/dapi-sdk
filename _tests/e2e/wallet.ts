// A customer wallet for the external-accounts e2e: an EOA on Base Sepolia that sends the ERC-20 transfer a wallet-funded
// payout asks for. Built on viem, a devDependency of the tests only; the SDK itself does not import it.
import { createPublicClient, createWalletClient, erc20Abi, http, type PublicClient, type WalletClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { base, baseSepolia } from 'viem/chains';

import { HexCheck, type Hex, type WalletFunding } from '../../src/index.ts';

/** What the scenario needs from a customer wallet. */
export interface TransferSender {
  readonly address: Hex;
  /** Sends the ERC-20 transfer of a wallet-funded payout and resolves with the hash once it is mined. */
  send(transfer: WalletFunding): Promise<Hex>;
}

export class CustomerWallet implements TransferSender {
  static readonly TRANSFER_GAS = 100_000n;
  static readonly CHAINS = [baseSepolia, base];

  readonly address: Hex;
  readonly rpcUrl: string;
  readonly chainId: number;
  readonly #account: PrivateKeyAccount;
  readonly #reads: PublicClient;
  readonly #writes: WalletClient;

  constructor(key: Hex, rpcUrl: string, chainId: number) {
    const chain = CustomerWallet.CHAINS.find((known) => known.id === chainId);
    if (!chain) throw new Error(`no Base chain with id ${chainId}`);
    this.#account = privateKeyToAccount(key);
    this.address = this.#account.address;
    this.rpcUrl = rpcUrl;
    this.chainId = chainId;
    this.#reads = createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient;
    this.#writes = createWalletClient({ account: this.#account, chain, transport: http(rpcUrl) });
  }

  static generate(rpcUrl: string, chainId: number): CustomerWallet {
    return new CustomerWallet(generatePrivateKey(), rpcUrl, chainId);
  }

  static fromKey(key: string, rpcUrl: string, chainId: number): CustomerWallet {
    const normalized = key.trim().replace(/^0x/, '');
    if (!/^[0-9a-fA-F]{64}$/.test(normalized)) throw new TypeError('a private key is 32 bytes of hex');
    return new CustomerWallet(`0x${normalized}`, rpcUrl, chainId);
  }

  eth(): Promise<bigint> {
    return this.#reads.getBalance({ address: this.address });
  }

  tokens(token: Hex): Promise<bigint> {
    return this.#reads.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [this.address] });
  }

  /** The ETH `count` token transfers cost at twice the current gas price, doubled again for the L1 data fee of Base. */
  async transferBudget(count: number): Promise<bigint> {
    return BigInt(count) * CustomerWallet.TRANSFER_GAS * (await this.#reads.getGasPrice()) * 4n;
  }

  async sendEth(to: Hex, wei: bigint): Promise<Hex> {
    return this.mined(await this.#writes.sendTransaction({ account: this.#account, chain: this.#writes.chain, to, value: wei }));
  }

  async sendTokens(token: Hex, to: Hex, amount: bigint): Promise<Hex> {
    const hash = await this.#writes.writeContract({
      account: this.#account,
      chain: this.#writes.chain,
      address: token,
      abi: erc20Abi,
      functionName: 'transfer',
      args: [to, amount],
    });
    return this.mined(hash);
  }

  /** Sends exactly what a verified transfer instruction names, and nothing when it names another wallet or chain. */
  async send(transfer: WalletFunding): Promise<Hex> {
    if (!HexCheck.same(transfer.fromAddress, this.address)) throw new Error(`the transfer leaves ${transfer.fromAddress}, not ${this.address}`);
    if (transfer.chainId !== this.chainId) throw new Error(`the transfer is on chain ${transfer.chainId}, this wallet on ${this.chainId}`);
    return this.sendTokens(transfer.tokenAddress as Hex, transfer.toAddress as Hex, BigInt(transfer.amountAtomic));
  }

  private async mined(hash: Hex): Promise<Hex> {
    const receipt = await this.#reads.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== 'success') throw new Error(`transaction ${hash} reverted`);
    return hash;
  }
}
