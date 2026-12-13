import json
import sys

from web3 import Web3

from app.chains import CHAINS
from app.schemas.api_clients.privy import PrivyAuthorizationPayload, PrivySecp256k1SignRpc
from app.schemas.wallet.evm import CoOwnerSigner, PreparedUserOperation, UserOperationV06Rpc
from app.services.security.privy.validation.operation_check import OperationCheck, TokenTransferCall
from app.services.wallet.direct_userop import ENTRY_POINT_V06, Call, compute_user_op_hash_v06
from app.services.wallet.execute_batch import ExecuteBatch
from app.services.wallet.smart_wallet_factory import SmartWalletFactory
from app.services.wallet.smart_wallet_signature import SmartWalletSignature

CHAIN_ID = 84532
APP_ID = "cmu4divcq000z0bjsr5c7kg35"
WALLET_ID = "abc123xyz"
USDC = Web3.to_checksum_address("0x036CbD53842c5426634e7929541eC2318f3dCF7e")
MAIN = Web3.to_checksum_address("0x8f3bd1c7a0e94f25b6d1c83a5e07f4b219ad6e80")
SUB = Web3.to_checksum_address("0x4444444444444444444444444444444444444444")
SIGNER = Web3.to_checksum_address("0x2222222222222222222222222222222222222222")
CO_OWNER = Web3.to_checksum_address("0x6666666666666666666666666666666666666666")
RECIPIENT = Web3.to_checksum_address("0x1111111111111111111111111111111111111111")
AMOUNT = 5_000_000
EXPIRY = 1_773_679_620_000
DIGEST = "0x" + "51" * 32
PAYMASTER = "0x2faeb0760d4230ef2ac21496bb4f0b47d634fd4c" + "01" * 65


def prepared(sender: str, calls: list[Call], *, init_code: bytes = b"", wallet_index: int = 0, co_owner=None, paymaster: str = "0x"):
    call_data = ExecuteBatch.encode(calls)
    fields = dict(
        sender=sender,
        nonce=0xABCDEF0000000000000000,
        init_code=init_code,
        call_data=call_data,
        call_gas_limit=0x30D40,
        verification_gas_limit=0x927C0,
        pre_verification_gas=0xC350,
        max_fee_per_gas=0x59682F00,
        max_priority_fee_per_gas=0xF4240,
        paymaster_and_data=bytes.fromhex(paymaster.removeprefix("0x")),
    )
    op_hash = compute_user_op_hash_v06(**fields, entry_point=ENTRY_POINT_V06, chain_id=CHAIN_ID)
    rpc = UserOperationV06Rpc(
        sender=sender,
        nonce=hex(fields["nonce"]),
        initCode="0x" + init_code.hex(),
        callData="0x" + call_data.hex(),
        callGasLimit=hex(fields["call_gas_limit"]),
        verificationGasLimit=hex(fields["verification_gas_limit"]),
        preVerificationGas=hex(fields["pre_verification_gas"]),
        maxFeePerGas=hex(fields["max_fee_per_gas"]),
        maxPriorityFeePerGas=hex(fields["max_priority_fee_per_gas"]),
        paymasterAndData=paymaster,
        signature="0x",
    )
    return PreparedUserOperation(
        operation=rpc,
        entry_point=ENTRY_POINT_V06,
        chain_id=CHAIN_ID,
        owner_index=0,
        user_operation_hash="0x" + bytes(op_hash).hex(),
        co_owner=co_owner,
        wallet_index=wallet_index,
    )


def payload(hash_hex: str) -> str:
    return PrivyAuthorizationPayload(
        url=f"https://api.privy.io/v1/wallets/{WALLET_ID}/rpc",
        headers={"privy-app-id": APP_ID, "privy-request-expiry": str(EXPIRY)},
        body=PrivySecp256k1SignRpc.body_for(hash_hex),
    ).encoded()


def response(op: PreparedUserOperation, recipient: str | None) -> dict:
    return {
        "outcome": "payload",
        "approvalId": "3f1d2c9e-8b7a-4c5d-9e0f-1a2b3c4d5e6f",
        "payload": payload(op.user_operation_hash),
        "userOperation": op.model_dump(mode="json", by_alias=True),
        "message": None,
        "text": None,
        "kernelOperation": None,
        "signerUpdate": None,
        "recipient": recipient,
        "expiresAt": "2026-03-16T16:47:00Z",
        "escrowId": None,
    }


transfer = TokenTransferCall.of(USDC, RECIPIENT, AMOUNT)
main = prepared(MAIN, [transfer], paymaster=PAYMASTER)
OperationCheck.same(main, sender=MAIN, calls=[transfer], chain_id=CHAIN_ID)
sub = prepared(SUB, [transfer], init_code=SmartWalletFactory.init_code(SIGNER, 1), wallet_index=1)
OperationCheck.same(sub, sender=SUB, calls=[transfer], signer=SIGNER, wallet_index=1, chain_id=CHAIN_ID)
approve = Call(target=USDC, value=0, data=bytes.fromhex("095ea7b3") + bytes(12) + bytes.fromhex(RECIPIENT[2:]) + AMOUNT.to_bytes(32, "big"))
mixed = prepared(MAIN, [transfer, approve])
co_owner = prepared(CO_OWNER, list(ExecuteBatch.through(MAIN, [transfer])) if hasattr(ExecuteBatch, "through") else [Call(target=MAIN, value=0, data=ExecuteBatch.encode([transfer]))], co_owner=CoOwnerSigner(smart_wallet=CO_OWNER, owner_index=1))
OperationCheck.same(co_owner, sender=MAIN, calls=[transfer], chain_id=CHAIN_ID)

replay_safe = SmartWalletSignature.replay_safe_hash(account=MAIN, digest=DIGEST, chain_id=CHAIN_ID)
message = {
    "outcome": "payload",
    "approvalId": "7a2e5c10-3b4d-4e6f-8a9b-0c1d2e3f4a5b",
    "payload": payload(replay_safe),
    "userOperation": None,
    "message": {"digest": DIGEST, "replaySafeHash": replay_safe, "ownerIndex": 0, "typedData": {"primaryType": "Order"}, "coOwner": None},
    "text": None,
    "kernelOperation": None,
    "signerUpdate": None,
    "recipient": None,
    "expiresAt": "2026-03-16T16:47:00Z",
    "escrowId": None,
}

json.dump(
    {
        "chainId": CHAIN_ID,
        "appId": APP_ID,
        "requestExpiry": EXPIRY,
        "token": USDC,
        "mainWallet": MAIN,
        "subWallet": SUB,
        "recipient": RECIPIENT,
        "amountAtomic": str(AMOUNT),
        "digest": DIGEST,
        "replaySafeHash": replay_safe,
        "main": response(main, RECIPIENT),
        "sub": response(sub, RECIPIENT),
        "mixed": response(mixed, RECIPIENT),
        "coOwner": response(co_owner, RECIPIENT),
        "message": message,
    },
    sys.stdout,
    indent=2,
)
print()
