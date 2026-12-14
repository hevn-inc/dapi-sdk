export type EnvironmentName = 'sandbox' | 'production';

export interface Environment {
  name: EnvironmentName;
  apiUrl: string;
  chainId: number;
  privyAppId: string;
}

export const ENVIRONMENTS: Readonly<Record<EnvironmentName, Environment>> = {
  sandbox: {
    name: 'sandbox',
    apiUrl: 'https://sandbox-api.hevn.finance/api/v1',
    chainId: 84532,
    privyAppId: 'cmu4divcq000z0bjsr5c7kg35',
  },
  production: {
    name: 'production',
    apiUrl: 'https://api.hevn.finance/api/v1',
    chainId: 8453,
    privyAppId: 'cmnueil3100ix0djpyc86514h',
  },
};

export const API_SUFFIX = '/api/v1';

export function resolveEnvironment(env: EnvironmentName | Environment): Environment {
  const resolved = typeof env === 'string' ? ENVIRONMENTS[env] : env;
  if (!resolved) throw new Error(`Unknown HEVN environment: ${String(env)}`);
  const apiUrl = resolved.apiUrl.replace(/\/+$/, '');
  if (!apiUrl.endsWith(API_SUFFIX)) throw new Error(`HEVN apiUrl must end in ${API_SUFFIX}, got ${resolved.apiUrl}`);
  return { ...resolved, apiUrl };
}

export function environmentFromEnv(): Environment {
  const base = ENVIRONMENTS[process.env.HEVN_ENV === 'production' ? 'production' : 'sandbox'];
  return {
    ...base,
    apiUrl: process.env.HEVN_API_URL || base.apiUrl,
    privyAppId: process.env.HEVN_PRIVY_APP_ID || base.privyAppId,
  };
}

export interface TokenSpec {
  symbol: string;
  decimals: number;
  addresses: Readonly<Record<number, `0x${string}`>>;
}

export const TOKENS: Readonly<Record<string, TokenSpec>> = {
  USDC: {
    symbol: 'USDC',
    decimals: 6,
    addresses: {
      8453: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      84532: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      1: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      42161: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
      10: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
      137: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
      11155111: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      421614: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d',
      11155420: '0x5fd84259d66Cd46123540766Be93DFE6D43130D7',
      80002: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582',
    },
  },
  EURC: {
    symbol: 'EURC',
    decimals: 6,
    addresses: { 8453: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42', 84532: '0x808456652fdb597867f38412077A9182bf77359F' },
  },
  RD: {
    symbol: 'RD',
    decimals: 6,
    addresses: { 8453: '0x3788806fF15b639146A0309218190572FF365059' },
  },
};

export const WALLET_CHAINS: Readonly<Record<EnvironmentName, Readonly<Record<string, number>>>> = {
  production: { base: 8453, eth: 1, arb: 42161, op: 10, pol: 137 },
  sandbox: { base: 84532, eth: 11155111, arb: 421614, op: 11155420, pol: 80002 },
};

export const ENTRY_POINT_V06 = '0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789';
export const SMART_WALLET_FACTORY = '0x0BA5ED0c6AA8c49038F819E587E2633c4A9F428a';

export const SIGNING_WINDOW_MS = 5 * 60_000;
export const REQUEST_EXPIRY_MS = 4 * 60_000;
