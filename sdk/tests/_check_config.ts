import { deriveConfigPda } from "../src/pda";
import { createSolanaRpc, address } from "@solana/kit";

const PROGRAM_ID = "msg1HUokizeZS27dAb4fRZzBeBCnFJ3aYZKuZNhd1Pb";
const API_KEY = process.env.HELIUS_API_KEY;
const rpc = createSolanaRpc(`https://devnet.helius-rpc.com/?api-key=${API_KEY}` as any);

async function main() {
  const pda = await deriveConfigPda(PROGRAM_ID);
  console.log("Config PDA:", pda);
  const acc = await rpc.getAccountInfo(address(pda), { encoding: "base64" }).send();
  console.log("Exists:", !!acc.value);
  if (acc.value) {
    const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
    console.log("Data length:", data.length);
    // Parse fee vault (offset 40-72)
    const { getBase58Decoder } = await import("@solana/kit");
    const feeVault = getBase58Decoder().decode(data.subarray(40, 72));
    console.log("Fee vault:", feeVault);
  }
}
main().catch(console.error);
