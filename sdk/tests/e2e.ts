/**
 * End-to-end protocol test — exercises every flow on devnet.
 * 
 * Creates 3 wallets (Alice=owner, Bob=member, Carol=member),
 * tests: registration, DMs, servers, public channels, private channels,
 * standalone groups, discovery, key rotation, member removal, server leave, close.
 * 
 * Usage: npx tsx tests/e2e.ts
 * Requires: HELIUS_API_KEY env var, ~/.config/solana/id.json (devnet, funded)
 */

import { MessagingClient, ChannelType, Role } from "../src/index";
import { deriveServerMemberPda, deriveChannelPda } from "../src/pda";
import { Keypair } from "@solana/web3.js";
import { readFileSync } from "fs";
import nacl from "tweetnacl";

const PROGRAM_ID = "msg1HUokizeZS27dAb4fRZzBeBCnFJ3aYZKuZNhd1Pb";
const API_KEY = process.env.HELIUS_API_KEY || "dummy";
const USE_LOCAL = process.env.USE_LOCAL === "1" || !process.env.HELIUS_API_KEY;
const RPC_URL = USE_LOCAL ? "http://127.0.0.1:8899" : `https://devnet.helius-rpc.com/?api-key=${API_KEY}`;
const WS_URL = USE_LOCAL ? "ws://127.0.0.1:8900" : `wss://devnet.helius-rpc.com/?api-key=${API_KEY}`;
if (USE_LOCAL) console.log("⚡ Using local validator");

// Load funder wallet (pays for everything)
const funderBytes = new Uint8Array(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf-8")));

// Generate 3 fresh keypairs for testing
function generateKeypair(): Uint8Array {
  const kp = nacl.sign.keyPair();
  return new Uint8Array([...kp.secretKey]); // 64 bytes: secret(32) + public(32)
}

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: boolean, label: string) {
  if (condition) {
    console.log(`  ✅ ${label}`);
    passed++;
  } else {
    console.log(`  ❌ ${label}`);
    failed++;
    failures.push(label);
  }
}

async function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function main() {
  console.log("\n🧪 messaging.sh E2E Test Suite\n");
  console.log("Generating wallets...");
  
  const aliceKp = generateKeypair();
  const bobKp = generateKeypair();
  const carolKp = generateKeypair();

  // All 3 wallets are fresh — funded from the funder wallet (Sally's main key)
  
  const commonOpts = {
    apiKey: API_KEY,
    network: "devnet" as const,
    programId: PROGRAM_ID,
    ...(USE_LOCAL ? { rpcUrl: RPC_URL } : {}),
  };

  const alice = new MessagingClient({
    ...commonOpts, keypair: aliceKp,
    keysDir: "/tmp/e2e-test-keys-alice",
  });

  const bob = new MessagingClient({
    ...commonOpts, keypair: bobKp,
    keysDir: "/tmp/e2e-test-keys-bob",
  });

  const carol = new MessagingClient({
    ...commonOpts, keypair: carolKp,
    keysDir: "/tmp/e2e-test-keys-carol",
  });

  // Fund all 3 test wallets from funder (Sally's main wallet)
  const aliceAddr = Keypair.fromSecretKey(aliceKp).publicKey.toBase58();
  const bobAddr = Keypair.fromSecretKey(bobKp).publicKey.toBase58();
  const carolAddr = Keypair.fromSecretKey(carolKp).publicKey.toBase58();
  
  console.log(`  Alice: ${aliceAddr}`);
  console.log(`  Bob:   ${bobAddr}`);
  console.log(`  Carol: ${carolAddr}`);

  // Alice needs more SOL — she creates servers, channels, profiles, etc.
  console.log("Funding Alice (0.15 SOL), Bob & Carol (0.03 SOL each)...");
  const { Connection, Transaction, SystemProgram, PublicKey } = await import("@solana/web3.js");
  const { sendAndConfirmTransaction } = await import("@solana/web3.js");
  const conn = new Connection(RPC_URL, "confirmed");
  const funderKeypair = Keypair.fromSecretKey(funderBytes);
  
  const funding: [string, string, number][] = [
    ["Alice", aliceAddr, 150_000_000],
    ["Bob", bobAddr, 30_000_000],
    ["Carol", carolAddr, 30_000_000],
  ];
  for (const [name, addr, lamports] of funding) {
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: funderKeypair.publicKey,
        toPubkey: new PublicKey(addr),
        lamports,
      })
    );
    await sendAndConfirmTransaction(conn, tx, [funderKeypair]);
    console.log(`  ${name} funded ✓`);
  }

  // ==============================
  // 1. REGISTRATION
  // ==============================
  console.log("\n📝 1. Registration\n");
  
  const aliceInit = await alice.init();
  assert(!!aliceInit.encryptionAddress, "Alice registered");
  
  const bobInit = await bob.init();
  assert(!!bobInit.encryptionAddress, "Bob registered");
  
  const carolInit = await carol.init();
  assert(!!carolInit.encryptionAddress, "Carol registered");

  // Verify lookup works
  const aliceEncKey = await bob.lookupEncryptionKey(aliceAddr);
  assert(aliceEncKey === aliceInit.encryptionAddress, "Alice encryption key lookup matches");

  // ==============================
  // 2. DIRECT MESSAGES
  // ==============================
  console.log("\n💬 2. Direct Messages\n");
  
  const dmText = `e2e test DM ${Date.now()}`;
  const dmSigs = await alice.send(bobAddr, dmText);
  assert(dmSigs.length > 0, `Alice sent DM to Bob (${dmSigs[0].slice(0, 12)}...)`);
  
  await sleep(8000); // wait for indexing
  
  let bobDMs: any[] = [];
  try {
    bobDMs = await bob.read({ limit: 50 });
  } catch (e: any) {
    console.log("  ⚠️  Bob read error:", e.message?.slice(0, 100));
  }
  console.log(`  📊 Bob found ${bobDMs.length} DMs`);
  if (bobDMs.length > 0) {
    for (const m of bobDMs) console.log(`    from: ${m.sender.slice(0,8)}... text: ${m.text}`);
  }
  const found = bobDMs.find(m => m.text === dmText);
  assert(!!found, `Bob can read and decrypt Alice's DM`);
  assert(found?.sender === aliceAddr, "DM sender is Alice");

  // ==============================
  // 3. SERVERS
  // ==============================
  console.log("\n🏢 3. Servers\n");
  
  let serverId: string, serverPda: string;
  try {
    const result = await alice.createServer("Test Server");
    serverId = result.serverId;
    serverPda = result.serverPda;
  } catch (e: any) {
    console.log("  CreateServer error:", e.message);
    if (e.context?.logs) {
      for (const log of e.context.logs) console.log("    ", log);
    }
    if (e.cause?.context) console.log("  Cause context:", JSON.stringify(e.cause.context));
    throw e;
  }
  assert(!!serverId, `Server created: ${serverId.slice(0, 12)}...`);
  
  // Verify server on-chain
  const serverData = await alice.getServer(serverId);
  assert(serverData !== null, "Server account exists on-chain");
  assert(serverData?.name?.trim() === "Test Server", `Server name: "${serverData?.name?.trim()}"`);
  assert(serverData?.owner === aliceAddr, "Alice is server owner");

  // Check Alice's ServerMember
  const aliceMember = await alice.getServerMember(serverId);
  assert(aliceMember !== null, "Alice has ServerMember");
  assert(aliceMember?.role === Role.Owner, "Alice role = Owner");
  assert(aliceMember!.keyWraps.length === 1, "Alice has 1 key wrap (v0)");

  // Unwrap server key
  const aliceEncPubkey = new Uint8Array(Buffer.from(aliceInit.encryptionAddress!, "base64"));
  // Actually, we need the raw enc pubkey bytes. Let's get from lookupEncryptionKey or from init.
  // The encryptionAddress from init() is a base58 pubkey string, not base64.
  // Let's use the helper:
  const aliceEncKeyStr = await alice.lookupEncryptionKey(aliceAddr);
  assert(!!aliceEncKeyStr, "Alice enc key resolvable");

  // For unwrapKey, we need the wrapper's encryption pubkey as Uint8Array
  // When Alice creates server, she wraps the key for herself using her own X25519 key
  // So wrapper = Alice's own encryption pubkey
  const { addressToBytes } = await import("../src/utils");
  const aliceEncPubBytes = addressToBytes(aliceEncKeyStr!);
  const serverKey = alice.unwrapKey(aliceMember!.keyWraps[0].wrappedKey, aliceMember!.keyWraps[0].nonce, aliceEncPubBytes);
  assert(serverKey !== null && serverKey!.length === 32, "Alice unwrapped server key (32 bytes)");

  // ==============================
  // 4. SERVER MEMBERS (INVITE)
  // ==============================
  console.log("\n👥 4. Server Members — Invite\n");
  
  await alice.inviteToServer(serverId, bobAddr, [serverKey!]);
  const bobMember = await bob.getServerMember(serverId);
  assert(bobMember !== null, "Bob invited to server");
  assert(bobMember?.role === Role.Member, "Bob role = Member");
  assert(bobMember!.keyWraps.length === 1, "Bob has 1 key wrap");

  // Bob can unwrap the key (wrapped by Alice)
  const bobServerKey = bob.unwrapKey(bobMember!.keyWraps[0].wrappedKey, bobMember!.keyWraps[0].nonce, aliceEncPubBytes);
  assert(bobServerKey !== null, "Bob can unwrap server key");
  assert(
    serverKey !== null && bobServerKey !== null && Buffer.from(serverKey!).equals(Buffer.from(bobServerKey!)),
    "Bob's unwrapped key matches Alice's key"
  );

  // Invite Carol too
  await alice.inviteToServer(serverId, carolAddr, [serverKey!]);
  const carolMember = await carol.getServerMember(serverId);
  assert(carolMember !== null, "Carol invited to server");

  // ==============================
  // 5. PUBLIC CHANNEL
  // ==============================
  console.log("\n📢 5. Public Channel\n");
  
  const { channelId: pubChId, channelPda: pubChPda } = await alice.createChannel({
    serverId,
    channelType: ChannelType.Public,
    members: [],
  });
  assert(!!pubChId, `Public channel created: ${pubChId.slice(0, 12)}...`);

  // Alice sends message to public channel
  const aliceSMPda = await deriveServerMemberPda(serverId, aliceAddr, PROGRAM_ID);
  const pubMsg = `hello public ${Date.now()}`;
  const pubSig = await alice.sendChannelMessage({
    channelPda: pubChPda,
    message: pubMsg,
    channelKey: serverKey!,
    keyVersion: 0,
    senderServerMemberPda: aliceSMPda,
  });
  assert(!!pubSig, "Alice sent public channel message");

  // Bob sends too
  const bobSMPda = await deriveServerMemberPda(serverId, bobAddr, PROGRAM_ID);
  const bobPubMsg = `bob here ${Date.now()}`;
  await bob.sendChannelMessage({
    channelPda: pubChPda,
    message: bobPubMsg,
    channelKey: bobServerKey!,
    keyVersion: 0,
    senderServerMemberPda: bobSMPda,
  });
  assert(true, "Bob sent public channel message");

  // Read back
  await sleep(3000);
  const pubMsgs = await alice.readChannelMessages(pubChId, serverKey!);
  assert(pubMsgs.length >= 2, `Read ${pubMsgs.length} public channel messages`);
  const foundPub = pubMsgs.find(m => m.text === pubMsg);
  assert(!!foundPub, "Alice's message decrypted correctly");

  // ==============================
  // 6. PRIVATE CHANNEL (in server)
  // ==============================
  console.log("\n🔒 6. Private Channel (server)\n");
  
  const { channelId: privChId, channelPda: privChPda } = await alice.createChannel({
    serverId,
    channelType: ChannelType.Private,
    members: [aliceAddr, bobAddr],
  });
  assert(!!privChId, `Private channel created: ${privChId.slice(0, 12)}...`);

  // Alice's channel member
  const aliceChMember = await alice.getChannelMember(privChId);
  assert(aliceChMember !== null, "Alice has ChannelMember for private channel");
  
  const privKey = alice.unwrapKey(aliceChMember!.keyWraps[0].wrappedKey, aliceChMember!.keyWraps[0].nonce, aliceEncPubBytes);
  assert(privKey !== null, "Alice unwrapped private channel key");

  // Send private message
  const privMsg = `secret ${Date.now()}`;
  await alice.sendChannelMessage({
    channelPda: privChPda,
    message: privMsg,
    channelKey: privKey!,
    keyVersion: 0,
  });
  assert(true, "Alice sent private channel message");

  await sleep(3000);
  const privMsgs = await bob.readChannelMessages(privChId, privKey!);
  // Bob should be able to read (has the key)
  // Note: Bob needs to unwrap his own key
  const bobChMember = await bob.getChannelMember(privChId);
  const bobPrivKey = bob.unwrapKey(bobChMember!.keyWraps[0].wrappedKey, bobChMember!.keyWraps[0].nonce, aliceEncPubBytes);
  const bobPrivMsgs = await bob.readChannelMessages(privChId, bobPrivKey!);
  const foundPriv = bobPrivMsgs.find(m => m.text === privMsg);
  assert(!!foundPriv, "Bob decrypted private channel message");

  // Carol should NOT be in this channel
  const carolChMember = await carol.getChannelMember(privChId);
  assert(carolChMember === null, "Carol is NOT in private channel");

  // ==============================
  // 7. STANDALONE GROUP (no server)
  // ==============================
  console.log("\n👋 7. Standalone Group DM\n");
  
  const { channelId: groupId, channelPda: groupPda } = await alice.createChannel({
    members: [aliceAddr, bobAddr, carolAddr],
  });
  assert(!!groupId, `Standalone group created: ${groupId.slice(0, 12)}...`);

  const groupChannel = await alice.getChannel(groupId, 0);
  assert(groupChannel !== null, "Group channel on-chain");
  assert(groupChannel?.serverId === null, "No server ID (standalone)");
  assert(groupChannel?.members.length === 3, "3 members in group");

  // ==============================
  // 8. DISCOVERY
  // ==============================
  console.log("\n🔍 8. Discovery\n");
  
  const aliceServers = await alice.getMyServers();
  assert(aliceServers.length >= 1, `Alice in ${aliceServers.length} server(s)`);
  const foundServer = aliceServers.find(s => s.server.serverId === serverId);
  assert(!!foundServer, "Alice discovers Test Server");

  const bobServers = await bob.getMyServers();
  assert(bobServers.some(s => s.server.serverId === serverId), "Bob discovers Test Server");

  const bobChannels = await bob.getMyChannels();
  assert(bobChannels.length >= 2, `Bob in ${bobChannels.length} channel(s) (private + group)`);

  const serverChannels = await alice.getServerChannels(serverId);
  assert(serverChannels.length >= 2, `Server has ${serverChannels.length} channel(s)`);

  const serverMembers = await alice.getServerMembers(serverId);
  assert(serverMembers.length === 3, `Server has ${serverMembers.length} members`);

  // ==============================
  // 9. UPDATE SERVER
  // ==============================
  console.log("\n✏️  9. Update Server\n");
  
  await alice.updateServer(serverId, "Renamed Server");
  const updated = await alice.getServer(serverId);
  assert(updated?.name?.trim() === "Renamed Server", `Server renamed: "${updated?.name?.trim()}"`);

  // ==============================
  // 10. REMOVE MEMBER (key rotation)
  // ==============================
  console.log("\n🚫 10. Remove Member + Key Rotation\n");
  
  const remainingAfterCarol = [aliceAddr, bobAddr];
  await alice.removeServerMember(serverId, carolAddr, remainingAfterCarol);
  
  const carolAfter = await carol.getServerMember(serverId);
  assert(carolAfter === null, "Carol's ServerMember closed");

  const aliceAfterRemove = await alice.getServerMember(serverId);
  assert(aliceAfterRemove!.keyWraps.length === 2, `Alice now has ${aliceAfterRemove!.keyWraps.length} key wraps (v0 + v1)`);

  // New key (v1) should be different from old key (v0)
  const newServerKey = alice.unwrapKey(aliceAfterRemove!.keyWraps[1].wrappedKey, aliceAfterRemove!.keyWraps[1].nonce, aliceEncPubBytes);
  assert(newServerKey !== null, "Alice unwraps rotated key v1");
  assert(!Buffer.from(serverKey!).equals(Buffer.from(newServerKey!)), "Rotated key is different from original");

  const membersAfterRemove = await alice.getServerMembers(serverId);
  assert(membersAfterRemove.length === 2, "2 members remain after removal");

  // ==============================
  // 11. LEAVE SERVER (voluntary)
  // ==============================
  console.log("\n🚪 11. Leave Server\n");
  
  await bob.leaveServer(serverId, [aliceAddr]); // only Alice remains
  const bobAfterLeave = await bob.getServerMember(serverId);
  assert(bobAfterLeave === null, "Bob's ServerMember closed after leave");

  const aliceAfterLeave = await alice.getServerMember(serverId);
  assert(aliceAfterLeave!.keyWraps.length === 3, `Alice has ${aliceAfterLeave!.keyWraps.length} key wraps (v0,v1,v2)`);

  // ==============================
  // 12. CLOSE SERVER
  // ==============================
  console.log("\n🗑️  12. Close Server\n");
  
  await alice.closeServer(serverId, [aliceAddr]);
  const closedServer = await alice.getServer(serverId);
  assert(closedServer === null, "Server account closed");

  // ==============================
  // V2: PROFILES & USERNAMES
  // ==============================
  console.log("\n👤 V2.1 Profiles & Usernames\n");

  // Clean up any existing profile first
  try { await alice.deleteProfile(); } catch {}

  // Use unique usernames per run to avoid stale UsernameLookup PDAs from previous runs
  const runId = Date.now().toString(36);
  const aliceUser1 = `at_${runId}`;
  const aliceUser2 = `ar_${runId}`;
  const aliceUser3 = `af_${runId}`;
  
  const aliceSig1 = await alice.setProfile(aliceUser1, "Alice Test", "https://example.com/alice.png");
  assert(!!aliceSig1, "Alice set profile");

  const aliceProfile = await alice.getProfile();
  assert(aliceProfile?.username === aliceUser1, `Alice username: ${aliceProfile?.username}`);
  assert(aliceProfile?.displayName === "Alice Test", `Alice displayName: ${aliceProfile?.displayName}`);
  assert(aliceProfile?.avatarUri === "https://example.com/alice.png", `Alice avatarUri set`);

  // Lookup by username
  const lookedUp = await alice.lookupUsername(aliceUser1);
  assert(lookedUp?.owner === aliceAddr, `lookupUsername returns Alice's wallet`);

  // Update profile (display name only)
  await alice.updateProfile("Alice Updated", "https://example.com/alice2.png");
  const updatedProfile = await alice.getProfile();
  assert(updatedProfile?.displayName === "Alice Updated", `displayName updated`);
  assert(updatedProfile?.username === aliceUser1, `username unchanged after updateProfile`);

  // Username change via delete + recreate
  await alice.deleteProfile();
  await alice.setProfile(aliceUser2, "Alice Updated");
  const renamedProfile = await alice.getProfile();
  assert(renamedProfile?.username === aliceUser2, `username changed to ${aliceUser2}`);

  // Old username freed
  const oldLookup = await alice.lookupUsername(aliceUser1);
  assert(oldLookup === null, `old username freed`);

  // New username resolves
  const newLookup = await alice.lookupUsername(aliceUser2);
  assert(newLookup?.owner === aliceAddr, `new username resolves`);

  // Username uniqueness — Bob can't take Alice's username
  await bob.init();
  let usernameTaken = false;
  try {
    await bob.setProfile(aliceUser2, "Bob Fake");
  } catch { usernameTaken = true; }
  assert(usernameTaken, `Bob can't take Alice's username`);

  // Bob gets his own username
  const bobUsername = `bob_${runId}`;
  try { await bob.deleteProfile(); } catch {}
  await bob.setProfile(bobUsername, "Bob Test");
  const bobProfile = await bob.getProfile();
  assert(bobProfile?.username === bobUsername, `Bob username: ${bobProfile?.username}`);

  // Delete profile
  await alice.deleteProfile();
  const deletedProfile = await alice.getProfile();
  assert(deletedProfile === null, `Alice profile deleted`);
  const freedUsername = await alice.lookupUsername(aliceUser2);
  assert(freedUsername === null, `Username freed after delete`);

  // Re-create Alice profile for further tests
  await alice.setProfile(aliceUser3, "Alice Final");

  // ==============================
  // V2: CHANNEL METADATA
  // ==============================
  console.log("\n📝 V2.2 Channel Metadata\n");

  // Create a new server + channel for metadata tests
  const metaServer = await alice.createServer("meta-test-server");
  const metaServerId = metaServer.serverId;
  await alice.inviteToServer(metaServerId, bobAddr, []);

  const metaCh = await alice.createChannel({
    serverId: metaServerId,
    channelType: ChannelType.Public,
    members: [],
  });
  const metaChId = metaCh.channelId;

  await alice.setChannelMeta(metaChId, "general", "Main chat channel", "https://example.com/icon.png");
  const chMeta = await alice.getChannelMeta(metaChId);
  assert(chMeta?.name === "general", `Channel name: ${chMeta?.name}`);
  assert(chMeta?.description === "Main chat channel", `Channel description set`);

  // Update channel meta
  await alice.updateChannelMeta(metaChId, "general-updated", "Updated description");
  const chMetaUpdated = await alice.getChannelMeta(metaChId);
  assert(chMetaUpdated?.name === "general-updated", `Channel name updated`);

  // ==============================
  // V2: SERVER METADATA
  // ==============================
  console.log("\n🏢 V2.3 Server Metadata\n");

  await alice.setServerMeta(metaServerId, "A test server", "https://example.com/server.png", "https://example.com");
  const sMeta = await alice.getServerMeta(metaServerId);
  assert(sMeta?.description === "A test server", `Server description: ${sMeta?.description}`);
  assert(sMeta?.website === "https://example.com", `Server website set`);

  await alice.updateServerMeta(metaServerId, "Updated server desc", "https://example.com/server2.png", "https://updated.com");
  const sMetaUpdated = await alice.getServerMeta(metaServerId);
  assert(sMetaUpdated?.description === "Updated server desc", `Server description updated`);

  // ==============================
  // V2: ADMIN PERMISSIONS
  // ==============================
  console.log("\n🔑 V2.4 Admin Permissions\n");

  const { Permission } = await import("../src/types");

  // Grant Bob admin with MANAGE_CHANNELS
  await alice.grantPermissions(metaServerId, bobAddr, Permission.MANAGE_CHANNELS | Permission.SEND_MESSAGES);
  const bobAdmin = await alice.getServerAdmin(metaServerId, bobAddr);
  assert(bobAdmin !== null, `Bob has admin record`);
  assert(bobAdmin!.permissions === (Permission.MANAGE_CHANNELS | Permission.SEND_MESSAGES), `Bob permissions: ${bobAdmin!.permissions}`);

  // List all admins
  const admins = await alice.getServerAdmins(metaServerId);
  assert(admins.length === 1, `1 admin found (Bob)`);

  // Revoke permissions
  await alice.revokePermissions(metaServerId, bobAddr);
  const revokedAdmin = await alice.getServerAdmin(metaServerId, bobAddr);
  assert(revokedAdmin === null, `Bob admin revoked`);

  // ==============================
  // V2: NOTES ON INVITE/REMOVE
  // ==============================
  console.log("\n📝 V2.5 Invite/Remove Notes\n");

  // Remove Bob with a note
  await alice.removeServerMember(metaServerId, bobAddr, [aliceAddr], { note: "testing notes" });
  const bobRemoved = await alice.getServerMember(metaServerId, bobAddr);
  assert(bobRemoved === null, `Bob removed with note`);

  // Re-invite Bob with a note
  const aliceMetaMember = await alice.getServerMember(metaServerId, aliceAddr);
  const aliceEncKeyForNote = await alice.lookupEncryptionKey(aliceAddr);
  const aliceEncBytesForNote = addressToBytes(aliceEncKeyForNote!);
  const aliceMetaKeys = aliceMetaMember!.keyWraps
    .map(kw => alice.unwrapKey(kw.wrappedKey, kw.nonce, aliceEncBytesForNote))
    .filter((k): k is Uint8Array => k !== null);
  await alice.inviteToServer(metaServerId, bobAddr, aliceMetaKeys, { note: "welcome back" });
  const bobReinvited = await alice.getServerMember(metaServerId, bobAddr);
  assert(bobReinvited !== null, `Bob re-invited with note`);
  // Clean up
  await alice.removeServerMember(metaServerId, bobAddr, [aliceAddr]);

  // ==============================
  // V2: CHANNEL ALLOCATION EFFICIENCY
  // ==============================
  console.log("\n💰 V2.6 Channel Allocation Efficiency\n");

  // Create a public channel — should be cheap (~130 bytes)
  const pubCh = await alice.createChannel({
    serverId: metaServerId,
    channelType: ChannelType.Public,
    members: [],
  });
  const pubChAccount = await alice.getChannel(pubCh.channelId);
  assert(pubChAccount !== null, `Public channel created`);
  // Public channels have empty members vec
  assert(pubChAccount!.members.length === 0, `Public channel has 0 members in vec`);

  // Cleanup meta test server
  try {
    await alice.closeChannel(metaCh.channelPda, metaChId, []);
    await alice.closeChannel(pubCh.channelPda, pubCh.channelId, []);
    await alice.removeServerMember(metaServerId, bobAddr, [aliceAddr]);
    await alice.closeServer(metaServerId, [aliceAddr]);
    console.log("  ✅ Meta test server cleaned up");
  } catch (e: any) { console.log("  ⚠️  Meta cleanup:", e.message?.slice(0, 80)); }

  // Delete Bob's profile
  try { await bob.deleteProfile(); } catch {}

  // Delete Alice's profile  
  try { await alice.deleteProfile(); } catch {}

  // ==============================
  // 13. CLEANUP — reclaim rent
  // ==============================
  console.log("\n🧹 13. Cleanup — Reclaim Rent\n");

  // Close standalone group channel + members
  try {
    await alice.closeChannel(groupPda, groupId, [aliceAddr, bobAddr, carolAddr]);
    console.log("  ✅ Standalone group closed");
  } catch (e: any) { console.log("  ⚠️  Group close:", e.message?.slice(0, 60)); }

  // Delete Alice's test profile if it exists
  try {
    const p = await alice.getProfile();
    if (p) { await alice.deleteProfile(); console.log("  ✅ Alice profile deleted (cleanup)"); }
  } catch {}

  // Deregister all test wallets (all fresh keypairs, safe to clean up)
  for (const [name, inst] of [["Alice", alice], ["Bob", bob], ["Carol", carol]] as const) {
    try {
      await inst.deregister();
      console.log(`  ✅ ${name} deregistered`);
    } catch (e: any) { console.log(`  ⚠️  ${name} deregister: ${e.message?.slice(0, 60)}`); }
  }

  // ==============================
  // RESULTS
  // ==============================
  console.log("\n" + "=".repeat(50));
  console.log(`\n✅ Passed: ${passed}`);
  console.log(`❌ Failed: ${failed}`);
  if (failures.length > 0) {
    console.log("\nFailed tests:");
    failures.forEach(f => console.log(`  - ${f}`));
  }
  console.log();
  
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(e => {
  console.error("\n💥 Fatal error:", e);
  process.exit(1);
});
