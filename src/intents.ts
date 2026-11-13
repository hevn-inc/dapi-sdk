export type Hex = `0x${string}`;
export type MoneyAmount = string;
export type ClientId = `cl_${string}`;
export type AccountId = `acc_${string}`;
export type AccountKey = 'USDC' | 'EURC' | 'RD' | 'USDC_ARB' | 'FDIC_USD' | 'FDIC_EUR' | 'KYC_CARDS';
export type AccountChain = 'base' | 'arb' | 'eth' | 'op' | 'pol' | 'sol';
export type RailProduct = 'us' | 'swift' | 'eu' | 'uae' | 'uk' | 'br' | 'mx' | 'co' | 'ar' | 'au' | 'ng' | 'ca' | 'dk' | 'no' | (string & {});

export type AuthorizationKind = 'debit' | 'intent' | 'client' | 'wallet';
export type SettlementMode = 'message_signature' | 'order_signature';

export interface Approval {
  id: string;
  payload: string;
  expiresAt: string;
}

export interface DebitOperation {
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
  entryPoint: Hex;
}

export interface Debit {
  address: Hex;
  sourceAddress: Hex;
  amount: MoneyAmount;
  amountAtomic: string;
  token: string;
  chainId: number;
  operation: DebitOperation;
}

export interface Intent {
  digest: Hex;
  settles: SettlementMode | (string & {});
}

export interface WalletTransfer {
  chain: 'base';
  chainId: number;
  token: string;
  tokenAddress: Hex;
  fromAddress: Hex;
  toAddress: Hex;
  amount: MoneyAmount;
  amountAtomic: string;
  expiresAt: string;
}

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

export interface Quote {
  fromAmount: MoneyAmount;
  fromCurrency: string;
  sourceAccount?: AccountKey | null;
  toAmount: MoneyAmount;
  toCurrency: string;
  rate?: MoneyAmount | null;
  feeAmount?: MoneyAmount | null;
  feeCurrency?: string | null;
  expiresAt?: string | null;
}

export interface PayoutQuote extends Quote {
  fromChainId?: string | null;
  toChainId?: string | null;
}

export interface SwapQuote extends Quote {
  rate: MoneyAmount;
  feeAmount: MoneyAmount;
  feeCurrency: string;
  minimumToAmount?: MoneyAmount | null;
  estimated: boolean;
  etaHours?: number | null;
}

export type PayoutStatus = 'awaitingSignature' | 'submitted' | 'settled' | 'failed' | 'refunded';
export type SwapStatus = 'awaitingSignature' | 'submitted' | 'settled' | 'failed';

export interface CoSignable {
  id: string;
  /** Absent, with `approval`, `debit` and `intent`, on a replay of a payment that is no longer awaiting its signature: it is read, never signed. */
  authorization?: AuthorizationKind;
  approval: Approval | null;
  debit: Debit | null;
  intent: Intent | null;
  transfer?: WalletTransfer | null;
  quote: Quote | null;
}

export interface PayoutContact {
  contactId?: string | null;
  name?: string | null;
  address?: string | null;
  chainId?: string | null;
  token?: string | null;
}

export interface PayoutCreateInput {
  contactId: string;
  amount?: MoneyAmount;
  amountTo?: MoneyAmount;
  paymentReference?: string;
  purpose?: string;
  documentIds?: string[];
  bankId?: string;
  sourceAccount?: AccountKey | AccountId;
}

/** A payout of a client linked through HEVN Connect: paid from the client's main wallet and signed by its holder. */
export type HolderPayoutInput = Omit<PayoutCreateInput, 'sourceAccount'> & { sourceAccount?: AccountKey };

/** A payout funded by an external account: the customer's wallet sends the transfer. */
export type WalletPayoutInput = Omit<PayoutCreateInput, 'sourceAccount'> & { sourceAccount: AccountId };

export type HolderPayout = Payout & { authorization: 'client'; approval: null; debit: null; intent: null };
export type WalletPayout = Payout & { authorization: 'wallet'; approval: null; debit: null; intent: null };

export interface Payout extends CoSignable {
  kind: 'fiat' | 'onchain';
  status: PayoutStatus;
  idempotencyKey: string;
  quote: PayoutQuote | null;
  contact: PayoutContact | null;
}

export interface PayoutRead {
  id: string;
  kind: 'fiat' | 'onchain';
  status: PayoutStatus;
  quote?: PayoutQuote | null;
  transactionHash?: string | null;
  transactionId?: string | null;
  contact?: PayoutContact | null;
  paymentReference?: string | null;
  createdAt: string;
  settledAt?: string | null;
  attention?: { kind: 'rfi' | (string & {}); url: string } | null;
  failure?: { code: string } | null;
}

export interface PayoutPreview {
  toAmount: MoneyAmount;
  toCurrency: string;
  minAmount: MoneyAmount;
  feeAmount?: MoneyAmount | null;
  fixedFee?: MoneyAmount | null;
}

export interface Receipt {
  id: string;
  kind?: 'fiat' | 'onchain';
  status: PayoutStatus | SwapStatus;
  transactionHash?: string | null;
  transactionId?: string | null;
  pollUrl?: string | null;
  failure?: { code: string } | null;
}

export interface SwapCreateInput {
  sourceAccount: AccountKey | AccountId;
  destinationAccount: AccountKey | AccountId;
  amount?: MoneyAmount;
  amountTo?: MoneyAmount;
}

export interface Swap extends CoSignable {
  status: SwapStatus;
  idempotencyKey: string;
  sourceAccount: AccountKey | AccountId;
  destinationAccount: AccountKey | AccountId;
  quote: SwapQuote;
  /** Absent on a replay of a swap that was already funded: read `GET /swaps/{id}` instead of confirming. */
  approval: Approval | null;
}

export interface SwapPreview {
  sourceAccount: AccountKey | AccountId;
  destinationAccount: AccountKey | AccountId;
  quote: SwapQuote;
}

export interface SwapRead {
  id: string;
  status: SwapStatus;
  sourceAccount?: AccountKey | AccountId | null;
  destinationAccount?: AccountKey | AccountId | null;
  quote?: SwapQuote | null;
  transactionHash?: string | null;
  transactionId?: string | null;
  createdAt: string;
  settledAt?: string | null;
  failure?: { code: string } | null;
}

export type AccountKind = 'external' | 'sub';
export type SubAccountAsset = 'USDC' | 'RD';

export interface ExternalAccountInput {
  chain: AccountChain;
  address: string;
  label?: string;
}

export interface SubAccountInput {
  label?: string;
  asset?: SubAccountAsset;
}

export interface ClientAccount {
  accountId: AccountId;
  kind: AccountKind;
  asset: SubAccountAsset;
  chain: AccountChain;
  address: string;
  label?: string | null;
  balance: MoneyAmount;
  syncedAt?: string | null;
  createdAt: string;
}

export type ExternalAccount = ClientAccount & { kind: 'external' };
export type SubAccount = ClientAccount & { kind: 'sub'; chain: 'base'; address: Hex };

export interface RailBlocker {
  code: string;
  field: string;
  message: string;
  url?: string | null;
}

export interface RailRequisites {
  fields: Record<string, unknown>;
  holder: Record<string, unknown>;
  bankName?: string | null;
  paymentReference?: string | null;
  state: string;
}

export interface Rail {
  product: RailProduct;
  rail: string;
  currency: string;
  railCurrency: string;
  method: string;
  opened: boolean;
  status?: 'preparing' | 'active' | 'suspended' | 'closed' | null;
  feeBps: number;
  supportedAccounts: AccountKey[];
  destinationAccount?: AccountKey | null;
  minimumDeposit?: MoneyAmount | null;
  id?: string | null;
  accountId?: AccountId | null;
  requisites?: RailRequisites | null;
  blockers: RailBlocker[];
}

export interface RailList {
  rails: Rail[];
}

export interface RailOpenInput {
  product: RailProduct;
  accountId?: AccountId;
}

export interface RailRate {
  currency: string;
  rate?: MoneyAmount | null;
  fixedFee?: MoneyAmount | null;
  fixedFeeCurrency?: string | null;
}

export interface PayinCreateInput {
  amount?: MoneyAmount;
  amountTo?: MoneyAmount;
  currency: string;
  rail?: string;
  originChainId?: string;
  destinationAccount?: AccountKey | AccountId;
  refundAddress?: string;
}

export interface PayinQuote {
  amount: MoneyAmount;
  currency: string;
  settlementAmount: MoneyAmount;
  destinationAccount?: AccountKey | null;
  feeAmount?: MoneyAmount | null;
  feeCurrency?: string | null;
  rate?: MoneyAmount | null;
}

export type PayinStatus = 'pending' | 'awaitingFunds' | 'processing' | 'inReview' | 'completed' | 'failed' | 'refunded' | 'canceled';

export interface Payin {
  id: string;
  status: PayinStatus;
  rail?: string | null;
  quote: PayinQuote;
  paymentReference?: string | null;
  originChainId?: string | null;
  destinationChainId?: string | null;
  accountId?: AccountId | null;
  expiresAt?: string | null;
  createdAt: string;
}

export interface PayinInstructions {
  payinId: string;
  kind: string;
  amount: MoneyAmount;
  currency: string;
  paymentReference?: string | null;
  singleUse: boolean;
  expiresAt?: string | null;
  requisites?: RailRequisites | null;
  qrPayload?: string | null;
  url?: string | null;
  address?: string | null;
  memo?: string | null;
  chainId?: string | null;
}

export interface TransactionSide {
  amount: MoneyAmount;
  currency: string;
  usdRate?: MoneyAmount | null;
}

export type TransactionStatus = 'pending' | 'rfi' | 'success' | 'failed' | 'refunded';

export interface Transaction {
  id?: string | null;
  type: string;
  status: TransactionStatus;
  isIncome: boolean;
  from?: TransactionSide | null;
  to?: TransactionSide | null;
  fee?: TransactionSide | null;
  account?: AccountKey | null;
  counterparty?: string | null;
  paymentReference?: string | null;
  remitter?: string | null;
  txHash?: string | null;
  tag?: string | null;
  hasAttachments: boolean;
  accountId?: AccountId | null;
  createdAt: string;
}

export interface TransactionDetail extends Transaction {
  description?: string | null;
  explorerUrl?: string | null;
  traceNumber?: string | null;
  attachmentIds: string[];
}

export interface TransactionSummary {
  inflowUsd: MoneyAmount;
  inflowCount: number;
  outflowUsd: MoneyAmount;
  outflowCount: number;
  pendingInflowUsd: MoneyAmount;
  pendingInflowCount: number;
  pendingOutflowUsd: MoneyAmount;
  pendingOutflowCount: number;
}

export interface LedgerSync {
  syncedAt: string;
  written: number;
}

export interface ClientBalance {
  clientId: ClientId;
  baseSmartWallet?: Hex | null;
  accounts: { account: AccountKey; balance: MoneyAmount; usdValue: MoneyAmount; accountId?: AccountId | null }[];
  totalUsd: MoneyAmount;
}

export interface ChainToken {
  symbol: string;
  decimals: number;
  address?: string | null;
  native: boolean;
  account?: AccountKey | null;
}

export interface Chain {
  chain: string;
  name: string;
  chainId?: number | null;
  settlement: boolean;
  tokens: ChainToken[];
}

export interface ChainList {
  chains: Chain[];
}

export interface Rate {
  fromCurrency: string;
  toCurrency: string;
  rate: MoneyAmount;
  indicative: boolean;
}

export type EscrowVerb = 'authorize' | 'charge' | 'capture' | 'void' | 'refund';
export type EscrowAction = EscrowVerb | 'approve' | 'reject' | 'reclaim';
export type EscrowActionStatus = 'awaitingSignature' | 'signing' | 'submitted' | 'confirmed' | 'reverted' | 'failed' | 'superseded' | 'dropped';

export interface EscrowCreateInput {
  senderClientId: ClientId;
  receiverClientId: ClientId;
  token: string;
  maxAmount: MoneyAmount;
  approveWithin?: string;
  holdFor?: string;
  refundableFor?: string;
  feeBps?: number;
  reference?: Record<string, unknown>;
  description?: string;
  completionConditions?: string;
}

export interface EscrowActionInput {
  action: EscrowVerb;
  amount?: MoneyAmount;
  feeBps?: number;
}

export interface EscrowActionView {
  action: EscrowAction;
  idempotencyKey: string;
  status: EscrowActionStatus;
  amount?: MoneyAmount | null;
  feeBps?: number | null;
  transactionHash?: string | null;
  approval?: Approval | null;
}

export interface EscrowDeal {
  id: string;
  status: string;
  availableActions: EscrowAction[];
  sender: { clientId: ClientId };
  receiver: { clientId: ClientId };
  onchainEscrowUrl: string;
  description?: string | null;
  completionConditions?: string | null;
  token: string;
  maxAmount: MoneyAmount;
  authorizedAmount: MoneyAmount;
  capturableAmount: MoneyAmount;
  refundableAmount: MoneyAmount;
  windows: { approveBy: string; holdUntil: string; refundableUntil: string };
  action?: EscrowActionView | null;
  consistent?: boolean | null;
  createdAt: string;
  updatedAt: string;
}

export interface EscrowActionResult {
  deal: EscrowDeal;
  action: EscrowActionView;
  events: { name: string; transactionHash: string; blockNumber: number; amount?: MoneyAmount | null }[];
  pollUrl?: string | null;
}

export interface LoginChallenge {
  challengeId: string;
  payload: string;
  expiresAt: string;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  userId: ClientId;
}

export interface TransferPolicy {
  allowFiat: boolean;
  allowCrypto: boolean;
  allowThirdParty: boolean;
  allowEscrowThirdParty: boolean;
  allowSwap: boolean;
  allowPartnerGroupPayments: boolean;
  dualApproval: boolean;
  isFrozen: boolean;
  recoveryModeActivated: boolean;
}

export type ClientStatus = 'provisioning' | 'ready' | 'failed';

export interface Client {
  id: ClientId;
  status: ClientStatus;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  kybStatus?: string;
  kybApplicationId?: string | null;
  verifiedAt?: string | null;
  createdAt?: string;
  baseSmartWallet?: Hex | null;
  failure?: { code: string; message: string; retriable: boolean } | null;
  pollUrl?: string | null;
  transferPolicy?: TransferPolicy | null;
  [field: string]: unknown;
}

export interface ClientCreateInput {
  name: string;
  email: string;
  phone?: string;
}

export type ConnectAction = 'link' | 'sign' | 'verify';

/** `sign` names the payout its holder approves, `verify` the linked individual; neither field is accepted on another action. */
export type ConnectSessionInput =
  | { action: 'link'; redirectUri: string }
  | { action: 'sign'; payoutId: string; redirectUri: string }
  | { action: 'verify'; clientId: ClientId; redirectUri: string };

export interface ConnectSession {
  url: string;
  state: string;
  expiresAt: string;
}

export interface Contact {
  id: string;
  name: string;
  icon?: string | null;
  isExternal: boolean;
  createdAt: string;
  lastUsedAt?: string | null;
  email?: string | null;
  address?: Record<string, unknown> | null;
  bank?: Record<string, unknown> | null;
  crypto?: { chain?: string | null; token?: string | null; address: string } | null;
  userId?: string | null;
}

export interface ContactBlocker {
  code: string;
  message: string;
  field?: string | null;
}

export interface ContactCapabilityOption {
  bankId?: string | null;
  method: string;
  currency: string;
  available: boolean;
  minAmount: MoneyAmount;
  maxAmount?: MoneyAmount | null;
  feeBps?: number;
  fixedFee?: MoneyAmount | null;
  purposeRequired?: boolean;
  memoRequired?: boolean;
  documentsRequired?: boolean;
  blockers?: ContactBlocker[];
}

export interface ContactCapabilities {
  contactId: string;
  available: boolean;
  options?: ContactCapabilityOption[];
  blockers?: ContactBlocker[];
}

/** A bank transfer into a virtual account, or, without `bankId`, a faucet transfer to the main wallet or to the sub account in `accountId`. */
export type SandboxDepositInput =
  | { amount: MoneyAmount; bankId: string; remitter?: string; paymentReference?: string; token?: never; accountId?: never }
  | { amount: MoneyAmount; token?: 'USDC' | 'EURC' | 'RD' | 'USDC_ARB'; accountId?: AccountId; bankId?: never; remitter?: never; paymentReference?: never };

export interface SandboxCredit {
  depositId: string;
  status: PayoutStatus;
  token: string;
  amount: MoneyAmount;
  currency: string;
  idempotencyKey: string;
  payinId?: string | null;
  transactionId?: string | null;
  credited?: MoneyAmount | null;
  fee?: MoneyAmount | null;
  feeCurrency?: string | null;
  rate?: MoneyAmount | null;
  txHash?: string | null;
  accountId?: AccountId | null;
  pollUrl?: string | null;
}

export interface SandboxPayoutMove {
  payoutId: string;
  status: PayoutStatus;
  amount: MoneyAmount;
  currency: string;
  idempotencyKey: string;
  transactionId?: string | null;
  txHash?: string | null;
  refundTxHash?: string | null;
  accountId?: AccountId | null;
}

export interface SandboxTreasury {
  chainId: number;
  address: Hex;
  gasBalance: MoneyAmount;
  maxCredit: MoneyAmount;
  balances: { token: string; tokenAddress: Hex; balance: MoneyAmount }[];
}

export interface Page<Item> {
  items: Item[];
  nextCursor?: string | null;
  [field: string]: unknown;
}

export interface ExpectedDebit {
  token: string;
  amount: MoneyAmount;
  address?: Hex;
  from?: Hex;
}

export interface ExpectedQuote {
  fromAmount?: MoneyAmount;
  fromCurrency?: string;
  sourceAccount?: AccountKey;
  toAmount?: MoneyAmount;
  toCurrency?: string;
  minToAmount?: MoneyAmount;
  maxFeeAmount?: MoneyAmount;
}

export interface ExpectedIntent {
  smartWallet: Hex;
  settles?: SettlementMode;
}

export interface ExpectedTransfer {
  from: Hex;
  token?: string;
  amount?: MoneyAmount;
}

export interface CoSignExpectation {
  debit?: ExpectedDebit;
  intent?: ExpectedIntent;
  transfer?: ExpectedTransfer;
  quote?: ExpectedQuote;
  allow?: AuthorizationKind[];
}

export interface ExpectedEscrowAction {
  action: EscrowAction;
  amount?: MoneyAmount;
  feeBps?: number;
  idempotencyKey?: string;
}
