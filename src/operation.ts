import { keccak_256 } from '@noble/hashes/sha3.js';

import { HexCheck } from './encoding.ts';
import { ENTRY_POINT_V06, SMART_WALLET_FACTORY } from './environment.ts';
import type { Hex, PreparedUserOperation, UserOperationRpc } from './intents.ts';
import { IntentRefused } from './payload.ts';

export interface BatchCall {
  target: Hex;
  value: bigint;
  data: Buffer;
}

export interface TokenTransfer {
  token: Hex;
  to: Hex;
  amount: bigint;
}

export interface ExpectedOperation {
  signedHash: Hex;
  chainId: number;
  source: Hex;
  token: Hex;
  to: Hex;
  amount: bigint;
}

export class Abi {
  static readonly WORD = 32;
  static readonly MAX_UINT = (1n << 256n) - 1n;
  static readonly QUANTITY = /^0x[0-9a-fA-F]{1,64}$/;
  static readonly DATA = /^0x(?:[0-9a-fA-F]{2})*$/;

  static keccak(...parts: Uint8Array[]): Buffer {
    return Buffer.from(keccak_256(Buffer.concat(parts)));
  }

  static selector(signature: string): Buffer {
    return Abi.keccak(Buffer.from(signature, 'utf8')).subarray(0, 4);
  }

  static uint(value: bigint): Buffer {
    if (value < 0n || value > Abi.MAX_UINT) throw new RangeError(`${value} does not fit a uint256`);
    return Buffer.from(value.toString(16).padStart(64, '0'), 'hex');
  }

  static address(value: string): Buffer {
    if (!HexCheck.isAddress(value)) throw new TypeError(`${value} is not a 20-byte address`);
    return Buffer.from(value.slice(2).toLowerCase().padStart(64, '0'), 'hex');
  }

  static bytes(data: Uint8Array): Buffer {
    const padding = (Abi.WORD - (data.length % Abi.WORD)) % Abi.WORD;
    return Buffer.concat([Abi.uint(BigInt(data.length)), data, Buffer.alloc(padding)]);
  }

  static hex(bytes: Uint8Array): Hex {
    return `0x${Buffer.from(bytes).toString('hex')}`;
  }
}

class Words {
  readonly #bytes: Buffer;
  readonly #what: string;

  constructor(bytes: Buffer, what: string) {
    this.#bytes = bytes;
    this.#what = what;
  }

  get length(): number {
    return this.#bytes.length;
  }

  refuse(reason: string): IntentRefused {
    return new IntentRefused('operation_mismatch', `${this.#what} ${reason}.`, { field: 'callData' });
  }

  slice(offset: number, length: number): Buffer {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > this.#bytes.length) {
      throw this.refuse('is shorter than its own layout says');
    }
    return this.#bytes.subarray(offset, offset + length);
  }

  uint(offset: number): bigint {
    return BigInt(`0x${this.slice(offset, Abi.WORD).toString('hex')}`);
  }

  size(offset: number): number {
    const value = this.uint(offset);
    if (value > BigInt(this.#bytes.length)) throw this.refuse('is shorter than its own layout says');
    return Number(value);
  }

  address(offset: number): Hex {
    const word = this.slice(offset, Abi.WORD);
    if (!word.subarray(0, 12).equals(Buffer.alloc(12))) throw this.refuse('carries an address wider than 20 bytes');
    return Abi.hex(word.subarray(12));
  }

  padded(offset: number, length: number): Buffer {
    const data = this.slice(offset, length);
    const padding = (Abi.WORD - (length % Abi.WORD)) % Abi.WORD;
    if (!this.slice(offset + length, padding).equals(Buffer.alloc(padding))) throw this.refuse('carries bytes with non-zero padding');
    return data;
  }
}

export class UserOperation {
  static readonly EXECUTE_BATCH = Abi.selector('executeBatch((address,uint256,bytes)[])');
  static readonly TRANSFER = Abi.selector('transfer(address,uint256)');
  static readonly CREATE_ACCOUNT = Abi.selector('createAccount(bytes[],uint256)');
  static readonly MAX_CALLS = 32;
  static readonly QUANTITIES = ['nonce', 'callGasLimit', 'verificationGasLimit', 'preVerificationGas', 'maxFeePerGas', 'maxPriorityFeePerGas'] as const;
  static readonly BLOBS = ['initCode', 'callData', 'paymasterAndData'] as const;

  static refuse(field: string, message: string, details: Record<string, unknown> = {}): IntentRefused {
    return new IntentRefused('operation_mismatch', message, { field, ...details });
  }

  static quantity(operation: UserOperationRpc, field: (typeof UserOperation.QUANTITIES)[number]): bigint {
    const value: unknown = operation[field];
    if (typeof value !== 'string' || !Abi.QUANTITY.test(value)) throw UserOperation.refuse(field, `operation.${field} is not a hex quantity.`);
    return BigInt(value);
  }

  static blob(operation: UserOperationRpc, field: (typeof UserOperation.BLOBS)[number]): Buffer {
    const value: unknown = operation[field];
    if (typeof value !== 'string' || !Abi.DATA.test(value)) throw UserOperation.refuse(field, `operation.${field} is not hex bytes.`);
    return Buffer.from(value.slice(2), 'hex');
  }

  static hash(operation: UserOperationRpc, entryPoint: string, chainId: number): Hex {
    if (!HexCheck.isAddress(operation.sender)) throw UserOperation.refuse('sender', 'operation.sender is not a 20-byte address.');
    if (!HexCheck.isAddress(entryPoint)) throw UserOperation.refuse('entryPoint', 'entryPoint is not a 20-byte address.');
    const packed = Abi.keccak(
      Abi.address(operation.sender),
      Abi.uint(UserOperation.quantity(operation, 'nonce')),
      Abi.keccak(UserOperation.blob(operation, 'initCode')),
      Abi.keccak(UserOperation.blob(operation, 'callData')),
      Abi.uint(UserOperation.quantity(operation, 'callGasLimit')),
      Abi.uint(UserOperation.quantity(operation, 'verificationGasLimit')),
      Abi.uint(UserOperation.quantity(operation, 'preVerificationGas')),
      Abi.uint(UserOperation.quantity(operation, 'maxFeePerGas')),
      Abi.uint(UserOperation.quantity(operation, 'maxPriorityFeePerGas')),
      Abi.keccak(UserOperation.blob(operation, 'paymasterAndData')),
    );
    return Abi.hex(Abi.keccak(packed, Abi.address(entryPoint), Abi.uint(BigInt(chainId))));
  }

  static batch(calls: BatchCall[]): Buffer {
    const tuples = calls.map((call) => Buffer.concat([Abi.address(call.target), Abi.uint(call.value), Abi.uint(0x60n), Abi.bytes(call.data)]));
    let offset = calls.length * Abi.WORD;
    const offsets = tuples.map((tuple) => {
      const word = Abi.uint(BigInt(offset));
      offset += tuple.length;
      return word;
    });
    return Buffer.concat([UserOperation.EXECUTE_BATCH, Abi.uint(0x20n), Abi.uint(BigInt(calls.length)), ...offsets, ...tuples]);
  }

  static calls(callData: Buffer): BatchCall[] {
    const words = new Words(callData.subarray(4), 'The operation callData');
    if (!callData.subarray(0, 4).equals(UserOperation.EXECUTE_BATCH)) throw words.refuse('does not call executeBatch of the smart wallet');
    if (words.length % Abi.WORD !== 0 || words.uint(0) !== 0x20n) throw words.refuse('is not a canonical executeBatch encoding');
    const count = words.size(Abi.WORD);
    if (count > UserOperation.MAX_CALLS) throw words.refuse('holds too many calls');
    const base = 2 * Abi.WORD;
    const calls: BatchCall[] = [];
    let offset = count * Abi.WORD;
    for (let index = 0; index < count; index += 1) {
      if (words.uint(base + index * Abi.WORD) !== BigInt(offset)) throw words.refuse('is not a canonical executeBatch encoding');
      const tuple = base + offset;
      if (words.uint(tuple + 2 * Abi.WORD) !== 0x60n) throw words.refuse('is not a canonical executeBatch encoding');
      const length = words.size(tuple + 3 * Abi.WORD);
      const data = words.padded(tuple + 4 * Abi.WORD, length);
      calls.push({ target: words.address(tuple), value: words.uint(tuple + Abi.WORD), data });
      offset += 4 * Abi.WORD + Math.ceil(length / Abi.WORD) * Abi.WORD;
    }
    if (base + offset !== words.length || !UserOperation.batch(calls).equals(callData)) throw words.refuse('is not a canonical executeBatch encoding');
    return calls;
  }

  static transferCall(transfer: TokenTransfer): BatchCall {
    return { target: transfer.token, value: 0n, data: Buffer.concat([UserOperation.TRANSFER, Abi.address(transfer.to), Abi.uint(transfer.amount)]) };
  }

  static transfer(call: BatchCall): TokenTransfer {
    const words = new Words(call.data.subarray(4), 'The call inside the operation');
    if (call.data.length !== 4 + 2 * Abi.WORD || !call.data.subarray(0, 4).equals(UserOperation.TRANSFER)) {
      throw UserOperation.refuse('call', 'The operation makes a call other than an ERC-20 transfer(to, amount).', {
        target: call.target,
        selector: Abi.hex(call.data.subarray(0, 4)),
      });
    }
    return { token: call.target, to: words.address(0), amount: words.uint(Abi.WORD) };
  }

  static requireKnownFactory(initCode: Buffer): void {
    if (initCode.length === 0) return;
    const factory = Abi.hex(initCode.subarray(0, 20));
    if (initCode.length < 24 || !HexCheck.same(factory, SMART_WALLET_FACTORY) || !initCode.subarray(20, 24).equals(UserOperation.CREATE_ACCOUNT)) {
      throw UserOperation.refuse('initCode', 'The operation deploys its wallet through something other than createAccount of the smart wallet factory.', {
        factory,
        expected: SMART_WALLET_FACTORY,
      });
    }
  }

  static verify(prepared: PreparedUserOperation | null | undefined, expected: ExpectedOperation): UserOperationRpc {
    const operation = prepared?.operation;
    if (!prepared || typeof prepared !== 'object' || !operation || typeof operation !== 'object') {
      throw UserOperation.refuse('operation', 'The approval does not come with the operation it signs, so its hash cannot be checked.');
    }
    const differs = (field: string, actual: unknown, wanted: unknown) =>
      UserOperation.refuse(field, `The signed operation's ${field} is ${String(actual)}, expected ${String(wanted)}.`, { actual, expected: wanted });

    if (prepared.chainId !== expected.chainId) throw differs('chainId', prepared.chainId, expected.chainId);
    if (!HexCheck.same(prepared.entryPoint, ENTRY_POINT_V06)) throw differs('entryPoint', prepared.entryPoint, ENTRY_POINT_V06);
    const hash = UserOperation.hash(operation, prepared.entryPoint, expected.chainId);
    if (!HexCheck.same(hash, expected.signedHash)) {
      throw UserOperation.refuse('hash', 'The approval signs a hash other than the hash of the operation it comes with.', {
        signed: expected.signedHash,
        recomputed: hash,
      });
    }
    if (!HexCheck.same(hash, prepared.userOperationHash)) throw differs('userOperationHash', prepared.userOperationHash, hash);
    if (prepared.coOwner != null) {
      throw UserOperation.refuse('coOwner', 'The operation is sent by a co-owner wallet; a signing key signs only for its own account.', {
        coOwner: prepared.coOwner,
      });
    }
    if (!HexCheck.same(operation.sender, expected.source)) throw differs('sender', operation.sender, expected.source);
    UserOperation.requireKnownFactory(UserOperation.blob(operation, 'initCode'));

    const calls = UserOperation.calls(UserOperation.blob(operation, 'callData'));
    if (calls.length !== 1) throw differs('calls', `${calls.length} calls`, 'exactly one token transfer');
    const [call] = calls as [BatchCall];
    if (call.value !== 0n) throw differs('value', call.value, 0);
    if (!HexCheck.same(call.target, expected.token)) throw differs('token', call.target, expected.token);
    const transfer = UserOperation.transfer(call);
    if (!HexCheck.same(transfer.to, expected.to)) throw differs('recipient', transfer.to, expected.to);
    if (transfer.amount !== expected.amount) throw differs('amount', transfer.amount, expected.amount);
    return operation;
  }
}
