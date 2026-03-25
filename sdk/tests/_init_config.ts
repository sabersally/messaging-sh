/**
 * Initialize PlatformConfig on devnet/localhost for the unified program.
 */
import { buildInitializeConfigInstruction } from "../src/instructions";
import { deriveConfigPda } from "../src/pda";
import {
  createSolanaRpc, createSolanaRpcSubscriptions, address,
  pipe, createTransactionMessage, setTransactionMessageFeePayer,
  appendTransactionMessageInstruction, setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners, getSignatureFromTransaction,
  sendAndConfirmTransactionFactory, createKeyPairSignerFromBytes,
} from "@solana/kit";
import { readFileSync } from "fs";

const PROGRAM_ID = "msg1HUokizeZS27dAb4fRZzBeBCnFJ3aYZKuZNhd1Pb";
const API_KEY = process.env.HELIUS_API_KEY || "dummy";
const NETWORK = process.env.NETWORK || "devnet"; // "devnet" or "mainnet"
const USE_LOCAL = process.env.USE_LOCAL === "1";
const subdomain = NETWORK === "mainnet" ? "mainnet" : "devnet";
const RPC_URL = USE_LOCAL ? "http://127.0.0.1:8899" : `https://${subdomain}.helius-rpc.com/?api-key=${API_KEY}`;
const WS_URL = USE_LOCAL ? "ws://127.0.0.1:8900" : `wss://${subdomain}.helius-rpc.com/?api-key=${API_KEY}`;
const keypairBytes = new Uint8Array(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf-8")));

async function main() {
  const rpc = createSolanaRpc(RPC_URL as any);
  const ws = createSolanaRpcSubscriptions(WS_URL as any);
  const signer = await createKeyPairSignerFromBytes(keypairBytes);
  const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc: rpc as any, rpcSubscriptions: ws as any });

  const configPda = await deriveConfigPda(PROGRAM_ID);
  const myAddr = signer.address;

  console.log("Authority/FeeVault:", myAddr);
  console.log("Config PDA:", configPda);

  const ix = buildInitializeConfigInstruction({
    authority: myAddr,
    configPda,
    feeVault: myAddr, // fees go to us
    protocolFee: BigInt(5000), // 5000 lamports per message
    programId: PROGRAM_ID,
  });

  // Attach signer to payer + authority accounts
  ix.accounts[1] = { ...ix.accounts[1], signer };
  ix.accounts[2] = { ...ix.accounts[2], signer };

  const { value: bh } = await rpc.getLatestBlockhash().send();
  const txMsg = pipe(
    createTxMsg({ version: 0 }),
    m => setFee(signer.address, m),
    m => setLifetime(bh, m),
    m => appendIx(ix, m),
  );
  const signed = await signTx(txMsg);
  const sig = getSignatureFromTransaction(signed);
  await sendAndConfirm(signed as any, { commitment: "confirmed" });
  console.log("✅ PlatformConfig initialized:", sig);
}

function createTxMsg(opts: { version: number }) { return createTransactionMessage(opts); }
function setFee(addr: any, m: any) { return setTransactionMessageFeePayer(addr, m); }
function setLifetime(bh: any, m: any) { return setTransactionMessageLifetimeUsingBlockhash(bh, m); }
function appendIx(ix: any, m: any) { return appendTransactionMessageInstruction(ix, m); }
function signTx(m: any) { return signTransactionMessageWithSigners(m); }

main().catch(console.error);
