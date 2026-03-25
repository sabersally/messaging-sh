import { MessagingClient } from "../src/index";
import { readFileSync } from "fs";

const PROGRAM_ID = "msg1HUokizeZS27dAb4fRZzBeBCnFJ3aYZKuZNhd1Pb";
const API_KEY = process.env.HELIUS_API_KEY!;
const kp = new Uint8Array(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf-8")));

async function main() {
  const m = new MessagingClient({
    apiKey: API_KEY, network: "devnet", keypair: kp,
    programId: PROGRAM_ID, keysDir: "/tmp/e2e-test-keys-alice",
  });
  await m.init();
  console.log("Init done");
  
  try {
    const { serverId, serverPda, signature } = await m.createServer("Test Server");
    console.log("✅ Server created:", serverId);
    console.log("  PDA:", serverPda);
    console.log("  Sig:", signature);
  } catch (e: any) {
    console.log("❌ CreateServer failed:");
    console.log("  Message:", e.message);
    // Try to get simulation logs
    if (e.context?.logs) {
      console.log("  Logs:");
      for (const log of e.context.logs) console.log("    ", log);
    }
    if (e.cause) {
      console.log("  Cause:", e.cause.message);
      if (e.cause.context?.logs) {
        console.log("  Cause logs:");
        for (const log of e.cause.context.logs) console.log("    ", log);
      }
    }
  }
}
main().catch(console.error);
