export type Hex = `0x${string}`;
export type MoneyAmount = string | number;
export type ClientId = `cl_${string}`;
export type AccountId = string;
export type WalletToken = 'USDC' | 'EURC' | 'RD';
export type AccountKey = WalletToken | 'FDIC_USD' | 'FDIC_EUR';
export type SourceAccount = WalletToken | AccountId;
export type AccountChain = 'base' | 'arb' | 'eth' | 'op' | 'pol' | 'sol';
export type RailProduct = 'us' | 'swift' | 'eu' | 'uae' | 'uk' | 'br' | 'mx' | 'co' | 'ar' | 'au' | 'ng' | 'ca' | (string & {});
export type SettlementMode = 'deposit_address' | 'transaction' | 'order_signature' | 'message_signature';
export type QuoteFamily = 'payout' | 'swap';

export interface SecpSignRpc {
  method: 'secp256k1_sign';
  params: { hash: Hex };
}

export interface PersonalSignRpc {
  method: 'personal_sign';
  params: { message: string; encoding: 'utf-8' };
}

export type WalletRpc = SecpSignRpc | PersonalSignRpc;

export interface AuthorizationHeaders {
  'privy-app-id': string;
  'privy-request-expiry': string;
  'privy-idempotency-key'?: string;
}

export interface AuthorizationRequest<Body extends WalletRpc = WalletRpc> {
  version: 1;
  method: 'POST';
  url: string;
  headers: AuthorizationHeaders;
  body: Body;
}

export interface UserOperationRpc {
  sender: Hex;
  nonce: Hex;
  initCode: Hex;
  callData: Hex;
  callGasLimit: Hex;
  verificationGasLimit: Hex;
  preVerificationGas: Hex;
  maxFeePerGas: Hex;
  maxPriorityFeePerGas: Hex;
  paymasterAndData: Hex;
  signature: Hex;
}

export interface CoOwnerSigner {
  smartWallet: Hex;
  ownerIndex: number;
}

export interface PreparedUserOperation {
  operation: UserOperationRpc;
  entryPoint: Hex;
  chainId: number;
  ownerIndex: number;
  userOperationHash: Hex;
  coOwner: CoOwnerSigner | null;
  walletIndex: number;
}

export interface SignableMessage {
  digest: Hex;
  replaySafeHash: Hex;
  ownerIndex: number;
  typedData: unknown;
  coOwner: CoOwnerSigner | null;
}

export type SigningIntent =
  | { kind: 'payout' | 'swap'; quoteId: string; proposalId?: string }
  | { kind: 'quote_signature' | 'quote_approval'; quoteId: string; family: QuoteFamily };

export interface SigningPayload {
  outcome: 'payload';
  approvalId: string;
  payload: string;
  userOperation: PreparedUserOperation | null;
  message: SignableMessage | null;
  text: string | null;
  kernelOperation: unknown;
  signerUpdate: unknown;
  recipient: Hex | null;
  expiresAt: string | null;
  escrowId?: string | null;
}

export interface SigningSettled {
  outcome: 'proposal' | 'applied';
  proposal: Proposal | null;
  [field: string]: unknown;
}

export type SigningPrepared = SigningPayload | SigningSettled;

export interface SigningSubmitResult {
  status: 'submitted' | 'unconfirmed' | null;
  userOperationHash: Hex | null;
  quoteExecution: Submission | null;
  [field: string]: unknown;
}

export interface TokenApproval {
  token: string;
  spender: Hex;
  amount: string;
  transaction: EvmTransaction;
}

export interface EvmTransaction {
  chainId: number;
  to: Hex;
  data: Hex;
  value: string;
  gasLimit: string | null;
}

export interface TypedDataRequest {
  domain: Record<string, unknown>;
  types: Record<string, unknown>;
  primaryType: string;
  message: Record<string, unknown>;
  digest: Hex;
  signingScheme: 'eip712' | 'eip1271';
}

export interface ExecutionContract {
  mode: SettlementMode;
  depositAddress: string | null;
  depositMemo: string | null;
  depositAmount: string | null;
  depositToken: string | null;
  approval: TokenApproval | null;
  transaction: EvmTransaction | null;
  typedData: TypedDataRequest | null;
  requiresExecution: boolean;
  [field: string]: unknown;
}

export interface WalletFunding {
  network: string;
  chainId: number | null;
  token: WalletToken;
  tokenAddress: string;
  fromAddress: string;
  toAddress: string;
  amount: string;
  amountAtomic: string;
  expiresAt: string;
}

export interface Submission {
  status: string;
  executionContract: ExecutionContract | null;
  [field: string]: unknown;
}

export interface PayoutSubmission extends Submission {
  walletFunding: WalletFunding | null;
}

export interface Quote {
  quoteId: string;
  fromAmount: number;
  fromCurrency: string;
  toAmount: number;
  toCurrency: string;
  minToAmount: number | null;
  feeAmount: number | null;
  feeCurrency: string | null;
  rate: number | null;
  expiresAt: string | null;
  [field: string]: unknown;
}

export interface PayoutQuote extends Quote {
  paymentChannel: string;
  contactId: string | null;
  depositAddress: string | null;
  depositToken: string | null;
  recipientAddress: string | null;
  paymentReference: string | null;
}

export interface SwapQuote extends Quote {
  solver: string | null;
  estimated: boolean;
  allQuotes: unknown[];
}

export interface PayoutQuoteInput {
  contactId: string;
  amount?: number;
  amountTo?: number;
  sourceAccount?: SourceAccount;
  bankAccountId?: string;
  rail?: string;
  fundingMode?: 'balance' | 'deposit';
  documentIds?: string[];
  [field: string]: unknown;
}

export interface PayoutSubmitInput {
  paymentReference?: string;
  purpose?: string;
  documentIds?: string[];
}

export type PayoutInput = PayoutQuoteInput & PayoutSubmitInput;

export interface PayoutEstimateInput {
  amount: number;
  rail?: string;
  type?: string;
  tokenTo?: string;
  chainTo?: string;
  sourceAccount?: WalletToken;
}

export interface PayoutEstimate {
  currencyTo: string;
  amountTo: number;
  minAmount: number;
  fee: number | null;
  fixedFee: number | null;
  flatFee: number | null;
}

export type FundingStatus = 'awaiting' | 'funded' | 'expired' | 'cancelled';

export interface PayoutFunding {
  quoteId: string;
  status: FundingStatus;
  openedAt: string;
  expiresAt: string;
  validForDays: number;
  fundedTxHash: string | null;
  source: unknown;
  instruction: WalletFunding;
}

export interface SwapQuoteInput {
  from?: 'hevn' | AccountId;
  to?: 'hevn' | AccountId;
  fromToken?: WalletToken;
  toToken?: WalletToken;
  amount?: number;
  amountTo?: number;
  [field: string]: unknown;
}

export interface TransferStatus {
  id: string;
  quoteId: string;
  type: string;
  paymentChannel: string;
  status: string;
  fromAmount: number;
  fromCurrency: string;
  toAmount: number | null;
  toCurrency: string;
  originTxHash: string | null;
  destinationTxHash: string | null;
  transactionId: string | null;
  depositAddress: string | null;
  explorerUrl: string | null;
  errorMessage: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface Receipt {
  quoteId: string;
  status: string;
  userOperationHash?: Hex | null;
  transfer?: TransferStatus | null;
  execution?: Submission | null;
  proposal?: Proposal | null;
}

export interface Settlement<Q extends Quote = Quote> {
  quote: Q;
  submission: Submission;
  receipt: Receipt;
  funding?: WalletFunding;
}

export type UserAccountKind = 'base_smart_wallet' | 'fdic' | 'sub' | 'external';

export interface UserAccount {
  id: AccountId;
  userId: string;
  account: string;
  assetCode: string;
  balance: number;
  isActive: boolean;
  syncedAt: string | null;
  chain: AccountChain | null;
  address: string | null;
  label: string | null;
  [field: string]: unknown;
}

export type SubAccount = UserAccount & { account: 'sub/USDC' | 'sub/RD'; chain: 'base'; address: Hex };
export type ExternalAccount = UserAccount & { account: 'external/USDC'; chain: AccountChain; address: string };

export interface WalletBalance {
  accountId: string;
  chainId: string;
  walletType: 'base-aa-wallet' | 'base-main' | 'card' | 'fdic' | (string & {});
  balanceUsd: number;
  rawBalance: string;
  balanceByToken: Record<string, string>;
  custodial: boolean;
}

export interface UserAccountList {
  accounts: UserAccount[];
  wallets: WalletBalance[] | null;
  evmAddress: string | null;
  privyAddress: string | null;
}

export interface ExternalAccountInput {
  chain: AccountChain;
  address: string;
  label?: string;
}

export interface SubAccountInput {
  label?: string;
  asset?: 'USDC' | 'RD';
}

export interface User {
  id: string;
  email: string;
  name: string;
  isBusiness: boolean | null;
  verifiedAt: string | null;
  [field: string]: unknown;
}

export type ClientStatus = 'provisioning' | 'ready' | 'failed';

export interface Client {
  id: ClientId;
  status: ClientStatus;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  baseSmartWallet?: string | null;
  kybStatus?: string;
  kybApplicationId?: string | null;
  verifiedAt?: string | null;
  createdAt: string;
  failure?: { code: string; message: string } | null;
  pollUrl?: string | null;
  [field: string]: unknown;
}

export interface ClientCreateInput {
  name: string;
  email: string;
  phone?: string;
  accountType?: 'business' | 'personal';
  website?: string;
}

export interface ClientQuery {
  email?: string;
  status?: ClientStatus;
  limit?: number;
  cursor?: string;
  [field: string]: string | number | boolean | null | undefined;
}

export type ConnectAction = 'link' | 'sign' | 'verify';

export type ConnectSessionInput =
  | { action: 'link'; redirectUri: string }
  | { action: 'sign'; payoutId: string; redirectUri: string }
  | { action: 'verify'; clientId: ClientId; redirectUri: string };

export interface ConnectSession {
  url: string;
  state: string;
  expiresAt: string;
}

export interface CursorPage<Item> {
  items: Item[];
  nextCursor?: string | null;
}

export interface Contact {
  id: string;
  name: string;
  isExternal: boolean;
  createdAt: string;
  email?: string | null;
  bank?: Record<string, unknown> | null;
  crypto?: { chain?: string; token?: string; address?: string; [field: string]: unknown } | null;
  address?: Record<string, unknown> | null;
  [field: string]: unknown;
}

export interface ContactList {
  contacts: Contact[];
  total: number;
}

export interface CapabilityOption {
  bankAccountId?: string | null;
  sourceAccounts?: WalletToken[];
  available: boolean;
  minAmount?: number | null;
  fixedFee?: number | null;
  [field: string]: unknown;
}

export interface ContactCapabilities {
  available: boolean;
  contactId: string | null;
  options: CapabilityOption[];
  blockers: { code: string; [field: string]: unknown }[];
  recipient: Record<string, unknown>;
}

export interface Bank {
  id: string | null;
  product: RailProduct;
  rail: string;
  currency: string;
  method: string;
  status: string;
  accountId: string | null;
  requisites: Record<string, unknown> | null;
  blockers: { code: string; [field: string]: unknown }[];
  feeBps: string;
  [field: string]: unknown;
}

export interface BankList {
  banks: Bank[];
  allOptions: Bank[];
  closedBanks: Bank[];
}

export interface BankRequest {
  product: RailProduct;
  bank: Bank | null;
  kycUrl: string | null;
  kycStatus: string | null;
  blockers: { code: string; [field: string]: unknown }[];
}

export interface BankOpenInput {
  product: RailProduct;
  accountId?: AccountId;
}

export interface PayinQuoteInput {
  currency: string;
  amount?: number;
  amountTo?: number;
  originChainId?: string;
  rail?: string;
  destinationAccount?: SourceAccount;
  refundTo?: string;
  [field: string]: unknown;
}

export interface PayinInstructions {
  kind: string;
  amount: string;
  currency: string;
  paymentReference: string | null;
  singleUse: boolean;
  expiresAt: string | null;
  requisites: Record<string, unknown> | null;
  qrPayload: string | null;
  url: string | null;
  message: string | null;
}

export interface PayinSubmission extends Submission {
  paymentInstructions: PayinInstructions | null;
}

export type PayinStage = 'awaiting_deposit' | 'incomplete_deposit' | 'processing' | 'completed' | 'refunded' | 'failed' | 'expired' | 'cancelled';

export interface PayinStatus {
  quoteId: string;
  stage: PayinStage;
  amount: string | null;
  depositedAmount: string | null;
  currency: string | null;
  chain: string;
  amountOut: string | null;
  destinationAccount: string | null;
  depositAddress: string | null;
  originTxHash: string | null;
  transactionId: string | null;
  errorMessage: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface TransactionSide {
  amount: number | string;
  currency: string;
  usdRate?: number | string | null;
}

export interface Transaction {
  id: string;
  type: string;
  status: string;
  isIncome: boolean;
  time: string;
  name?: string | null;
  from?: TransactionSide | null;
  to?: TransactionSide | null;
  fee?: TransactionSide | null;
  account?: AccountKey | null;
  accountId?: AccountId | null;
  txHash?: string | null;
  paymentReference?: string | null;
  remitter?: string | null;
  tag?: string | null;
  hasAttachments?: boolean;
  [field: string]: unknown;
}

export interface TransactionList {
  transactions: Transaction[];
  summary: Record<string, unknown> | null;
}

export interface TransactionQuery {
  limit?: number;
  offset?: number;
  accountId?: AccountId;
  status?: string;
  type?: string;
  fromDate?: string;
  toDate?: string;
  [field: string]: string | number | boolean | null | undefined;
}

export interface Chain {
  [field: string]: unknown;
}

export interface ChainCatalog {
  tokens: Record<string, unknown>[];
  chains: Record<string, unknown>[];
}

export interface Rate {
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  indicative?: boolean;
}

export interface TransferRequestInput {
  contactId?: string;
  quoteId?: string;
  invoiceId?: string;
  amount?: number;
  memo?: string;
  paymentReference?: string;
  accountId?: AccountId;
  [field: string]: unknown;
}

export interface TransferRequest {
  id: string | null;
  status: string | null;
  quoteId: string | null;
  contactId: string | null;
  amount: number | null;
  approvalUrl: string | null;
  [field: string]: unknown;
}

export interface Proposal {
  id: string;
  kind: string;
  status: string;
  createdAt: string;
  [field: string]: unknown;
}

export interface SandboxDepositInput {
  amount: MoneyAmount;
  bankId?: string;
  token?: WalletToken;
  accountId?: AccountId;
  remitter?: string;
  paymentReference?: string;
}

export interface SandboxCryptoDepositInput {
  amount: MoneyAmount;
  token?: WalletToken;
  accountId?: AccountId;
}

export interface SandboxTransfer {
  id: string;
  quoteId: string | null;
  type: string;
  status: string;
  amount: string;
  currency: string;
  txHash: string | null;
  transactionId: string | null;
  accountId: string | null;
  [field: string]: unknown;
}

export interface SandboxTreasury {
  chainId: number;
  address: string;
  gasBalance: string;
  maxCredit: string;
  balances: { token: string; balance: string; [field: string]: unknown }[];
}

export interface ExpectedDebit {
  token?: WalletToken;
  amount?: MoneyAmount;
  address?: Hex;
  from?: Hex;
}

export interface ExpectedQuote {
  fromAmount?: MoneyAmount;
  fromCurrency?: string;
  toAmount?: MoneyAmount;
  toCurrency?: string;
  minToAmount?: MoneyAmount;
  maxFeeAmount?: MoneyAmount;
}

export interface ExpectedIntent {
  smartWallet?: Hex;
}

export interface ExpectedTransfer {
  from: string;
  token?: WalletToken;
  amount?: MoneyAmount;
}

export type AuthorizationKind = 'debit' | 'intent' | 'transfer';

export interface Expectation {
  debit?: ExpectedDebit;
  intent?: ExpectedIntent;
  transfer?: ExpectedTransfer;
  quote?: ExpectedQuote;
  allow?: AuthorizationKind[];
}

export interface DebitTerms {
  token: WalletToken;
  amount: MoneyAmount;
  address: Hex;
  from: Hex;
}
