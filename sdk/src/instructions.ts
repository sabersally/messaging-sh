import { address, AccountRole } from "@solana/kit";
import { addressToBytes } from "./utils";

// === Discriminators ===
const SEND_MESSAGE_DISC = new Uint8Array([57, 40, 34, 178, 189, 10, 65, 26]);
const REGISTER_DISC = new Uint8Array([211, 124, 67, 15, 211, 194, 178, 240]);
const UPDATE_ENCRYPTION_KEY_DISC = new Uint8Array([92, 233, 29, 101, 152, 97, 110, 235]);
const DEREGISTER_DISC = new Uint8Array([161, 178, 39, 189, 231, 224, 13, 187]);
const SET_MIN_FEE_DISC = new Uint8Array([114, 198, 35, 3, 41, 196, 194, 246]);
const INITIALIZE_CONFIG_DISC = new Uint8Array([208, 127, 21, 1, 194, 190, 196, 70]);
const UPDATE_CONFIG_DISC = new Uint8Array([29, 158, 252, 191, 10, 83, 219, 99]);

const CREATE_SERVER_DISC = new Uint8Array([212, 146, 77, 120, 151, 162, 87, 141]);
const INVITE_TO_SERVER_DISC = new Uint8Array([66, 101, 219, 126, 37, 136, 221, 208]);
const REMOVE_SERVER_MEMBER_DISC = new Uint8Array([198, 170, 160, 74, 220, 85, 169, 192]);
const LEAVE_SERVER_DISC = new Uint8Array([213, 113, 13, 56, 73, 150, 173, 43]);
const UPDATE_SERVER_DISC = new Uint8Array([15, 95, 145, 43, 112, 185, 243, 203]);
const CLOSE_SERVER_DISC = new Uint8Array([98, 52, 145, 25, 123, 111, 167, 40]);

const CREATE_CHANNEL_DISC = new Uint8Array([37, 105, 253, 99, 87, 46, 223, 20]);
const SEND_CHANNEL_MESSAGE_DISC = new Uint8Array([207, 181, 41, 74, 206, 175, 63, 159]);
const ADD_CHANNEL_MEMBERS_DISC = new Uint8Array([93, 252, 61, 110, 120, 252, 239, 227]);
const REMOVE_CHANNEL_MEMBER_DISC = new Uint8Array([130, 221, 127, 125, 11, 39, 37, 250]);
const CLOSE_CHANNEL_DISC = new Uint8Array([0, 104, 36, 1, 66, 0, 103, 157]);

const UPGRADE_CONFIG_DISC = new Uint8Array([129, 185, 25, 221, 96, 63, 251, 97]);
const SET_PROFILE_DISC = new Uint8Array([221, 221, 195, 121, 133, 71, 113, 170]);
const UPDATE_PROFILE_DISC = new Uint8Array([98, 67, 99, 206, 86, 115, 175, 1]);
const SET_CHANNEL_META_DISC = new Uint8Array([209, 37, 25, 98, 229, 189, 14, 226]);
const UPDATE_CHANNEL_META_DISC = new Uint8Array([209, 253, 21, 115, 14, 173, 99, 176]);
const SET_SERVER_META_DISC = new Uint8Array([40, 183, 7, 237, 200, 146, 76, 184]);
const UPDATE_SERVER_META_DISC = new Uint8Array([253, 217, 107, 147, 226, 57, 36, 203]);
const GRANT_PERMISSIONS_DISC = new Uint8Array([229, 213, 34, 13, 171, 239, 162, 71]);
const REVOKE_PERMISSIONS_DISC = new Uint8Array([115, 59, 136, 227, 198, 42, 189, 236]);

const DELETE_PROFILE_DISC = new Uint8Array([213, 96, 148, 104, 75, 217, 8, 131]);
const UPDATE_PRINCIPAL_DISC = new Uint8Array([210, 117, 245, 64, 177, 131, 121, 250]);
const REWRAP_SERVER_KEYS_DISC = new Uint8Array([54, 158, 125, 83, 43, 34, 75, 4]);
const REWRAP_CHANNEL_KEYS_DISC = new Uint8Array([168, 119, 30, 9, 54, 41, 103, 248]);

const DEFAULT_PROGRAM_ID = "msg1HUokizeZS27dAb4fRZzBeBCnFJ3aYZKuZNhd1Pb";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

type Instruction = { programAddress: ReturnType<typeof address>; accounts: any[]; data: Uint8Array };

/**
 * Encode a string into a fixed-size byte array, zero-padded.
 */
export function encodeFixedString(value: string, size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  const encoded = new TextEncoder().encode(value);
  bytes.set(encoded.subarray(0, size));
  return bytes;
}

/**
 * Compute SHA-256 hash of lowercase username bytes. Use for UsernameLookup PDA derivation.
 */
/**
 * Compute the SHA-256 hash of a username for PDA derivation.
 * Must match the on-chain logic: lowercase the full 32-byte padded array, then SHA-256.
 */
export async function computeUsernameHash(username: string): Promise<Uint8Array> {
  // Encode to 32-byte zero-padded array (matches on-chain [u8; 32])
  const padded = encodeFixedString(username.toLowerCase(), 32);
  const buf = new ArrayBuffer(padded.length);
  new Uint8Array(buf).set(padded);
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return new Uint8Array(hash);
}

// === Platform Config ===

export function buildInitializeConfigInstruction(params: {
  authority: string;
  configPda: string;
  feeVault: string;
  protocolFee: bigint;
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.authority;
  const data = new Uint8Array(48);
  data.set(INITIALIZE_CONFIG_DISC, 0);
  data.set(addressToBytes(params.feeVault), 8);
  new DataView(data.buffer).setBigUint64(40, params.protocolFee, true);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.configPda), role: AccountRole.WRITABLE },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
    ],
    data,
  };
}

export function buildUpdateConfigInstruction(params: {
  authority: string;
  configPda: string;
  feeVault?: string;
  protocolFee?: bigint;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const data = new Uint8Array(8 + 33 + 9);
  data.set(UPDATE_CONFIG_DISC, 0);
  if (params.feeVault) {
    data[8] = 1;
    data.set(addressToBytes(params.feeVault), 9);
  }
  if (params.protocolFee !== undefined) {
    data[41] = 1;
    new DataView(data.buffer).setBigUint64(42, params.protocolFee, true);
  }

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.configPda), role: AccountRole.WRITABLE },
      { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

// === Identity ===

export function buildRegisterInstruction(params: {
  owner: string;
  encryptionPubkey: Uint8Array;
  registryPda: string;
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.owner;
  const data = new Uint8Array(40);
  data.set(REGISTER_DISC, 0);
  data.set(params.encryptionPubkey, 8);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.registryPda), role: AccountRole.WRITABLE },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.owner), role: AccountRole.READONLY_SIGNER },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
    ],
    data,
  };
}

export function buildUpdateEncryptionKeyInstruction(params: {
  owner: string;
  newEncryptionPubkey: Uint8Array;
  registryPda: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const data = new Uint8Array(40);
  data.set(UPDATE_ENCRYPTION_KEY_DISC, 0);
  data.set(params.newEncryptionPubkey, 8);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.registryPda), role: AccountRole.WRITABLE },
      { address: address(params.owner), role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

export function buildSetMinFeeInstruction(params: {
  owner: string;
  registryPda: string;
  minFee: bigint;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const data = new Uint8Array(16);
  data.set(SET_MIN_FEE_DISC, 0);
  new DataView(data.buffer).setBigUint64(8, params.minFee, true);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.registryPda), role: AccountRole.WRITABLE },
      { address: address(params.owner), role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

export function buildDeregisterInstruction(params: {
  owner: string;
  registryPda: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const data = new Uint8Array(8);
  data.set(DEREGISTER_DISC, 0);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.registryPda), role: AccountRole.WRITABLE },
      { address: address(params.owner), role: AccountRole.WRITABLE_SIGNER },
    ],
    data,
  };
}

// === Direct Messages ===

export function buildSendMessageInstruction(params: {
  sender: string;
  recipient: string;
  ciphertext: Uint8Array;
  nonce: Uint8Array;
  configPda: string;
  feeVault: string;
  recipientRegistryPda: string;
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.sender;
  const recipientBytes = addressToBytes(params.recipient);
  const len = 8 + 32 + 4 + params.ciphertext.length + 24;
  const data = new Uint8Array(len);
  let offset = 0;
  data.set(SEND_MESSAGE_DISC, offset); offset += 8;
  data.set(recipientBytes, offset); offset += 32;
  new DataView(data.buffer).setUint32(offset, params.ciphertext.length, true); offset += 4;
  data.set(params.ciphertext, offset); offset += params.ciphertext.length;
  data.set(params.nonce, offset);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.sender), role: AccountRole.READONLY_SIGNER },
      { address: address(params.configPda), role: AccountRole.READONLY },
      { address: address(params.feeVault), role: AccountRole.WRITABLE },
      { address: address(params.recipientRegistryPda), role: AccountRole.READONLY },
      { address: address(params.recipient), role: AccountRole.WRITABLE },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
    ],
    data,
  };
}

// === Servers ===

export function buildCreateServerInstruction(params: {
  creator: string;
  serverPda: string;
  serverId: string;
  name: Uint8Array; // 32 bytes, zero-padded
  ownerKeyWrap: Uint8Array;
  ownerKeyNonce: Uint8Array; // 24 bytes
  ownerServerMemberPda: string;
  configPda: string;
  feeVault: string;
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.creator;
  // disc(8) + server_id(32) + name(32) + vec<u8> owner_key_wrap(4+len) + nonce(24)
  const len = 8 + 32 + 32 + 4 + params.ownerKeyWrap.length + 24;
  const data = new Uint8Array(len);
  let offset = 0;
  data.set(CREATE_SERVER_DISC, offset); offset += 8;
  data.set(addressToBytes(params.serverId), offset); offset += 32;
  data.set(params.name, offset); offset += 32;
  new DataView(data.buffer).setUint32(offset, params.ownerKeyWrap.length, true); offset += 4;
  data.set(params.ownerKeyWrap, offset); offset += params.ownerKeyWrap.length;
  data.set(params.ownerKeyNonce, offset);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.serverPda), role: AccountRole.WRITABLE },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.creator), role: AccountRole.READONLY_SIGNER },
      { address: address(params.configPda), role: AccountRole.READONLY },
      { address: address(params.feeVault), role: AccountRole.WRITABLE },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
      // remaining_accounts[0] = owner ServerMember PDA
      { address: address(params.ownerServerMemberPda), role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function buildInviteToServerInstruction(params: {
  serverId: string;
  serverPda: string;
  inviter: string;
  inviterMemberPda: string;
  newMember: string;
  newMemberPda: string;
  note?: string;
  keyWraps: Uint8Array[];
  keyNonces: Uint8Array[]; // 24 bytes each
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.inviter;
  // disc(8) + new_member(32) + vec<vec<u8>> key_wraps + vec<[u8;24]> key_nonces + note([u8;32])
  let len = 8 + 32 + 4;
  for (const kw of params.keyWraps) { len += 4 + kw.length; }
  len += 4 + 24 * params.keyNonces.length;
  len += 32; // note

  const data = new Uint8Array(len);
  const view = new DataView(data.buffer);
  let offset = 0;
  data.set(INVITE_TO_SERVER_DISC, offset); offset += 8;
  data.set(addressToBytes(params.newMember), offset); offset += 32;
  view.setUint32(offset, params.keyWraps.length, true); offset += 4;
  for (const kw of params.keyWraps) {
    view.setUint32(offset, kw.length, true); offset += 4;
    data.set(kw, offset); offset += kw.length;
  }
  view.setUint32(offset, params.keyNonces.length, true); offset += 4;
  for (const kn of params.keyNonces) {
    data.set(kn, offset); offset += 24;
  }
  // note: 32-byte fixed string
  const noteBytes = encodeFixedString(params.note ?? "", 32);
  data.set(noteBytes, offset); offset += 32;

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.serverPda), role: AccountRole.READONLY },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.inviter), role: AccountRole.READONLY_SIGNER },
      { address: address(params.inviterMemberPda), role: AccountRole.READONLY },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
      // remaining_accounts[0] = new member's ServerMember PDA
      { address: address(params.newMemberPda), role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function buildRemoveServerMemberInstruction(params: {
  serverId: string;
  serverPda: string;
  admin: string;
  removedMember: string;
  removedMemberPda: string;
  remainingMemberPdas: string[];
  newKeyWraps: Uint8Array[];
  newKeyNonces: Uint8Array[];
  note?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  // disc(8) + removed_member(32) + vec<vec<u8>> new_key_wraps + vec<[u8;24]> new_key_nonces + note([u8;32])
  let len = 8 + 32 + 4;
  for (const kw of params.newKeyWraps) { len += 4 + kw.length; }
  len += 4 + 24 * params.newKeyNonces.length;
  len += 32; // note

  const data = new Uint8Array(len);
  const view = new DataView(data.buffer);
  let offset = 0;
  data.set(REMOVE_SERVER_MEMBER_DISC, offset); offset += 8;
  data.set(addressToBytes(params.removedMember), offset); offset += 32;
  view.setUint32(offset, params.newKeyWraps.length, true); offset += 4;
  for (const kw of params.newKeyWraps) {
    view.setUint32(offset, kw.length, true); offset += 4;
    data.set(kw, offset); offset += kw.length;
  }
  view.setUint32(offset, params.newKeyNonces.length, true); offset += 4;
  for (const kn of params.newKeyNonces) {
    data.set(kn, offset); offset += 24;
  }
  // note: 32-byte fixed string
  const noteBytes = encodeFixedString(params.note ?? "", 32);
  data.set(noteBytes, offset); offset += 32;

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.serverPda), role: AccountRole.READONLY },
      { address: address(params.admin), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.removedMemberPda), role: AccountRole.WRITABLE },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
      // remaining_accounts: remaining member PDAs
      ...params.remainingMemberPdas.map(pda => ({
        address: address(pda), role: AccountRole.WRITABLE,
      })),
    ],
    data,
  };
}

export function buildLeaveServerInstruction(params: {
  serverId: string;
  serverPda: string;
  member: string;
  serverMemberPda: string;
  remainingMemberPdas: string[];
  newKeyWraps: Uint8Array[];
  newKeyNonces: Uint8Array[];
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  // disc(8) + vec<vec<u8>> new_key_wraps + vec<[u8;24]> new_key_nonces
  let len = 8 + 4;
  for (const kw of params.newKeyWraps) { len += 4 + kw.length; }
  len += 4 + 24 * params.newKeyNonces.length;

  const data = new Uint8Array(len);
  const view = new DataView(data.buffer);
  let offset = 0;
  data.set(LEAVE_SERVER_DISC, offset); offset += 8;
  view.setUint32(offset, params.newKeyWraps.length, true); offset += 4;
  for (const kw of params.newKeyWraps) {
    view.setUint32(offset, kw.length, true); offset += 4;
    data.set(kw, offset); offset += kw.length;
  }
  view.setUint32(offset, params.newKeyNonces.length, true); offset += 4;
  for (const kn of params.newKeyNonces) {
    data.set(kn, offset); offset += 24;
  }

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.serverPda), role: AccountRole.READONLY },
      { address: address(params.member), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.serverMemberPda), role: AccountRole.WRITABLE },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
      // remaining_accounts: remaining ServerMember PDAs
      ...params.remainingMemberPdas.map(pda => ({
        address: address(pda), role: AccountRole.WRITABLE,
      })),
    ],
    data,
  };
}

export function buildUpdateServerInstruction(params: {
  serverPda: string;
  owner: string;
  name: Uint8Array; // 32 bytes
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const data = new Uint8Array(8 + 32);
  data.set(UPDATE_SERVER_DISC, 0);
  data.set(params.name, 8);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.serverPda), role: AccountRole.WRITABLE },
      { address: address(params.owner), role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

export function buildCloseServerInstruction(params: {
  serverPda: string;
  owner: string;
  memberPubkeys: string[];
  memberPdas: string[];
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  // disc(8) + vec<Pubkey> member_pubkeys(4 + 32*N)
  const len = 8 + 4 + 32 * params.memberPubkeys.length;
  const data = new Uint8Array(len);
  let offset = 0;
  data.set(CLOSE_SERVER_DISC, offset); offset += 8;
  new DataView(data.buffer).setUint32(offset, params.memberPubkeys.length, true); offset += 4;
  for (const m of params.memberPubkeys) {
    data.set(addressToBytes(m), offset); offset += 32;
  }

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.serverPda), role: AccountRole.WRITABLE },
      { address: address(params.owner), role: AccountRole.WRITABLE_SIGNER },
      // remaining_accounts = ServerMember PDAs
      ...params.memberPdas.map(pda => ({
        address: address(pda), role: AccountRole.WRITABLE,
      })),
    ],
    data,
  };
}

// === Channels ===

export function buildCreateChannelInstruction(params: {
  creator: string;
  channelPda: string;
  channelId: string;
  serverId?: string; // None = standalone
  channelType: number; // 0=private, 1=public
  members: string[];
  keyWraps: Uint8Array[];
  keyNonces: Uint8Array[]; // 24 bytes each
  creatorServerMemberPda?: string; // required when serverId is set
  channelMemberPdas: string[]; // for private channels
  configPda: string;
  feeVault: string;
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.creator;
  // disc(8) + channel_id(32) + Option<Pubkey> server_id(1+32) + channel_type(1) + vec<Pubkey> members(4+32*N)
  // + vec<vec<u8>> key_wraps(4 + sum(4+len)) + vec<[u8;24]> key_nonces(4 + 24*N)
  let len = 8 + 32 + 33 + 1 + 4 + 32 * params.members.length + 4;
  for (const kw of params.keyWraps) { len += 4 + kw.length; }
  len += 4 + 24 * params.keyNonces.length;

  const data = new Uint8Array(len);
  const view = new DataView(data.buffer);
  let offset = 0;
  data.set(CREATE_CHANNEL_DISC, offset); offset += 8;
  data.set(addressToBytes(params.channelId), offset); offset += 32;
  // Option<Pubkey>
  if (params.serverId) {
    data[offset] = 1; offset += 1;
    data.set(addressToBytes(params.serverId), offset); offset += 32;
  } else {
    data[offset] = 0; offset += 1;
    offset += 32; // None still takes 32 bytes in Borsh Option<Pubkey>? No — Borsh Option is 1 + value if Some, 1 if None
  }
  // Fix: Borsh Option<T> = 0 for None (1 byte), 1 + T for Some
  // Recalculate — let me redo this properly

  // Actually let me rebuild with correct Borsh serialization
  const parts: Uint8Array[] = [];
  parts.push(CREATE_CHANNEL_DISC);
  parts.push(addressToBytes(params.channelId));
  // Option<Pubkey>
  if (params.serverId) {
    parts.push(new Uint8Array([1]));
    parts.push(addressToBytes(params.serverId));
  } else {
    parts.push(new Uint8Array([0]));
  }
  parts.push(new Uint8Array([params.channelType]));
  // Vec<Pubkey> members
  const membersLen = new Uint8Array(4);
  new DataView(membersLen.buffer).setUint32(0, params.members.length, true);
  parts.push(membersLen);
  for (const m of params.members) { parts.push(addressToBytes(m)); }
  // Vec<Vec<u8>> key_wraps
  const kwLen = new Uint8Array(4);
  new DataView(kwLen.buffer).setUint32(0, params.keyWraps.length, true);
  parts.push(kwLen);
  for (const kw of params.keyWraps) {
    const innerLen = new Uint8Array(4);
    new DataView(innerLen.buffer).setUint32(0, kw.length, true);
    parts.push(innerLen);
    parts.push(kw);
  }
  // Vec<[u8; 24]> key_nonces
  const knLen = new Uint8Array(4);
  new DataView(knLen.buffer).setUint32(0, params.keyNonces.length, true);
  parts.push(knLen);
  for (const kn of params.keyNonces) { parts.push(kn); }

  const totalLen = parts.reduce((s, p) => s + p.length, 0);
  const finalData = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) { finalData.set(p, pos); pos += p.length; }

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.channelPda), role: AccountRole.WRITABLE },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.creator), role: AccountRole.READONLY_SIGNER },
      { address: address(params.configPda), role: AccountRole.READONLY },
      { address: address(params.feeVault), role: AccountRole.WRITABLE },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
      // remaining_accounts: [creatorServerMemberPda (if server channel), ...ChannelMember PDAs (private only)]
      ...(params.creatorServerMemberPda ? [{ address: address(params.creatorServerMemberPda), role: AccountRole.READONLY as const }] : []),
      ...params.channelMemberPdas.map(pda => ({
        address: address(pda), role: AccountRole.WRITABLE,
      })),
    ],
    data: finalData,
  };
}

export function buildSendChannelMessageInstruction(params: {
  sender: string;
  channelPda: string;
  configPda: string;
  feeVault: string;
  ciphertext: Uint8Array;
  nonce: Uint8Array; // 24 bytes
  keyVersion: number;
  senderServerMemberPda?: string; // required for public channels
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.sender;
  // disc(8) + vec<u8> ciphertext(4+len) + nonce(24) + key_version(4)
  const len = 8 + 4 + params.ciphertext.length + 24 + 4;
  const data = new Uint8Array(len);
  const view = new DataView(data.buffer);
  let offset = 0;
  data.set(SEND_CHANNEL_MESSAGE_DISC, offset); offset += 8;
  view.setUint32(offset, params.ciphertext.length, true); offset += 4;
  data.set(params.ciphertext, offset); offset += params.ciphertext.length;
  data.set(params.nonce, offset); offset += 24;
  view.setUint32(offset, params.keyVersion, true);

  const accounts: any[] = [
    { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
    { address: address(params.sender), role: AccountRole.READONLY_SIGNER },
    { address: address(params.channelPda), role: AccountRole.READONLY },
    { address: address(params.configPda), role: AccountRole.READONLY },
    { address: address(params.feeVault), role: AccountRole.WRITABLE },
    { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
  ];

  // For public channels, sender's ServerMember PDA is required
  if (params.senderServerMemberPda) {
    accounts.push({ address: address(params.senderServerMemberPda), role: AccountRole.READONLY });
  }

  return { programAddress: address(programId), accounts, data };
}

export function buildAddChannelMembersInstruction(params: {
  creator: string;
  channelPda: string;
  newMembers: string[];
  // keyWraps[memberIdx][versionIdx] — each new member gets wraps for all versions
  keyWraps: Uint8Array[][];
  keyNonces: Uint8Array[][]; // 24 bytes each
  channelMemberPdas: string[];
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.creator;

  const parts: Uint8Array[] = [];
  parts.push(ADD_CHANNEL_MEMBERS_DISC);
  // Vec<Pubkey> new_members
  const nmLen = new Uint8Array(4);
  new DataView(nmLen.buffer).setUint32(0, params.newMembers.length, true);
  parts.push(nmLen);
  for (const m of params.newMembers) { parts.push(addressToBytes(m)); }
  // Vec<Vec<Vec<u8>>> key_wraps
  const outerLen = new Uint8Array(4);
  new DataView(outerLen.buffer).setUint32(0, params.keyWraps.length, true);
  parts.push(outerLen);
  for (const memberWraps of params.keyWraps) {
    const innerLen = new Uint8Array(4);
    new DataView(innerLen.buffer).setUint32(0, memberWraps.length, true);
    parts.push(innerLen);
    for (const wrap of memberWraps) {
      const wrapLen = new Uint8Array(4);
      new DataView(wrapLen.buffer).setUint32(0, wrap.length, true);
      parts.push(wrapLen);
      parts.push(wrap);
    }
  }
  // Vec<Vec<[u8; 24]>> key_nonces
  const outerNLen = new Uint8Array(4);
  new DataView(outerNLen.buffer).setUint32(0, params.keyNonces.length, true);
  parts.push(outerNLen);
  for (const memberNonces of params.keyNonces) {
    const innerNLen = new Uint8Array(4);
    new DataView(innerNLen.buffer).setUint32(0, memberNonces.length, true);
    parts.push(innerNLen);
    for (const nonce of memberNonces) { parts.push(nonce); }
  }

  const totalLen = parts.reduce((s, p) => s + p.length, 0);
  const data = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) { data.set(p, pos); pos += p.length; }

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.channelPda), role: AccountRole.WRITABLE },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.creator), role: AccountRole.READONLY_SIGNER },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
      ...params.channelMemberPdas.map(pda => ({
        address: address(pda), role: AccountRole.WRITABLE,
      })),
    ],
    data,
  };
}

/**
 * Remove a single member from a private channel. Rotates channel key.
 * To remove multiple members, call once per member (each bumps channel version).
 * The removed member's ChannelMember PDA is now a named Anchor account (closed safely
 * via #[account(close)]) to avoid the manual-lamport + CPI balance check bug.
 */
export function buildRemoveChannelMemberInstruction(params: {
  creator: string;
  oldChannelPda: string;
  newChannelPda: string;
  removedMember: string;
  removedMemberPda: string;
  newKeyWraps: Uint8Array[];
  newKeyNonces: Uint8Array[]; // 24 bytes each
  remainingMemberPdas: string[];
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.creator;

  const parts: Uint8Array[] = [];
  parts.push(REMOVE_CHANNEL_MEMBER_DISC);
  // Pubkey removed_member
  parts.push(addressToBytes(params.removedMember));
  // Vec<Vec<u8>> new_key_wraps
  const kwLen = new Uint8Array(4);
  new DataView(kwLen.buffer).setUint32(0, params.newKeyWraps.length, true);
  parts.push(kwLen);
  for (const kw of params.newKeyWraps) {
    const innerLen = new Uint8Array(4);
    new DataView(innerLen.buffer).setUint32(0, kw.length, true);
    parts.push(innerLen);
    parts.push(kw);
  }
  // Vec<[u8; 24]> new_key_nonces
  const knLen = new Uint8Array(4);
  new DataView(knLen.buffer).setUint32(0, params.newKeyNonces.length, true);
  parts.push(knLen);
  for (const kn of params.newKeyNonces) { parts.push(kn); }

  const totalLen = parts.reduce((s, p) => s + p.length, 0);
  const data = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) { data.set(p, pos); pos += p.length; }

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.oldChannelPda), role: AccountRole.WRITABLE },
      { address: address(params.newChannelPda), role: AccountRole.WRITABLE },
      { address: address(params.removedMemberPda), role: AccountRole.WRITABLE },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.creator), role: AccountRole.READONLY_SIGNER },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
      // remaining_accounts: remaining ChannelMember PDAs (for key wrap append)
      ...params.remainingMemberPdas.map(pda => ({
        address: address(pda), role: AccountRole.WRITABLE,
      })),
    ],
    data,
  };
}

export function buildCloseChannelInstruction(params: {
  creator: string;
  channelPda: string;
  channelMemberPdas: string[];
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const data = new Uint8Array(8);
  data.set(CLOSE_CHANNEL_DISC, 0);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.channelPda), role: AccountRole.WRITABLE },
      { address: address(params.creator), role: AccountRole.WRITABLE_SIGNER },
      ...params.channelMemberPdas.map(pda => ({
        address: address(pda), role: AccountRole.WRITABLE,
      })),
    ],
    data,
  };
}

// === Config Upgrade ===

export function buildUpgradeConfigInstruction(params: {
  configPda: string;
  authority: string;
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.authority;
  const data = new Uint8Array(8);
  data.set(UPGRADE_CONFIG_DISC, 0);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.configPda), role: AccountRole.WRITABLE },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
    ],
    data,
  };
}

// === Profiles ===

export function buildSetProfileInstruction(params: {
  profilePda: string;
  owner: string;
  username: Uint8Array; // 32 bytes
  principal?: string; // Optional: human/org wallet that controls this agent
  metadataUri?: Uint8Array; // Vec<u8> — variable length
  configPda: string;
  feeVault: string;
  usernameLookupPda: string;
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.owner;
  const uri = params.metadataUri ?? new Uint8Array(0);

  const parts: Uint8Array[] = [];
  parts.push(SET_PROFILE_DISC);
  parts.push(params.username); // [u8; 32]
  // Option<Pubkey> principal
  if (params.principal) {
    parts.push(new Uint8Array([1]));
    parts.push(addressToBytes(params.principal));
  } else {
    parts.push(new Uint8Array([0]));
  }
  // Vec<u8> metadata_uri
  const uriLen = new Uint8Array(4);
  new DataView(uriLen.buffer).setUint32(0, uri.length, true);
  parts.push(uriLen);
  parts.push(uri);

  const totalLen = parts.reduce((s, p) => s + p.length, 0);
  const data = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) { data.set(p, pos); pos += p.length; }

  const accounts: any[] = [
    { address: address(params.profilePda), role: AccountRole.WRITABLE },
    { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
    { address: address(params.owner), role: AccountRole.READONLY_SIGNER },
    { address: address(params.configPda), role: AccountRole.READONLY },
    { address: address(params.feeVault), role: AccountRole.WRITABLE },
    { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
    // remaining_accounts[0] = UsernameLookup PDA (mut)
    { address: address(params.usernameLookupPda), role: AccountRole.WRITABLE },
  ];
  // remaining_accounts[1] = principal wallet (Signer) if principal is set
  if (params.principal) {
    accounts.push({ address: address(params.principal), role: AccountRole.READONLY_SIGNER });
  }

  return { programAddress: address(programId), accounts, data };
}

export function buildUpdateProfileInstruction(params: {
  profilePda: string;
  owner: string;
  metadataUri: Uint8Array; // Vec<u8>
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.owner;
  // disc(8) + Vec<u8> metadata_uri
  const parts: Uint8Array[] = [];
  parts.push(UPDATE_PROFILE_DISC);
  const uriLen = new Uint8Array(4);
  new DataView(uriLen.buffer).setUint32(0, params.metadataUri.length, true);
  parts.push(uriLen);
  parts.push(params.metadataUri);

  const totalLen = parts.reduce((s, p) => s + p.length, 0);
  const data = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) { data.set(p, pos); pos += p.length; }

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.profilePda), role: AccountRole.WRITABLE },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.owner), role: AccountRole.READONLY_SIGNER },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
    ],
    data,
  };
}

export function buildUpdatePrincipalInstruction(params: {
  profilePda: string;
  owner: string;
  newPrincipal?: string; // None = remove principal
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const parts: Uint8Array[] = [];
  parts.push(UPDATE_PRINCIPAL_DISC);
  if (params.newPrincipal) {
    parts.push(new Uint8Array([1]));
    parts.push(addressToBytes(params.newPrincipal));
  } else {
    parts.push(new Uint8Array([0]));
  }

  const totalLen = parts.reduce((s, p) => s + p.length, 0);
  const data = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) { data.set(p, pos); pos += p.length; }

  const accounts: any[] = [
    { address: address(params.profilePda), role: AccountRole.WRITABLE },
    { address: address(params.owner), role: AccountRole.READONLY_SIGNER },
  ];
  if (params.newPrincipal) {
    accounts.push({ address: address(params.newPrincipal), role: AccountRole.READONLY_SIGNER });
  }

  return { programAddress: address(programId), accounts, data };
}



// === Channel Metadata ===

export function buildSetChannelMetaInstruction(params: {
  channelMetaPda: string;
  channelPda: string;
  authority: string;
  name: Uint8Array; // 32 bytes
  description: Uint8Array; // 128 bytes
  iconUri: Uint8Array; // 128 bytes
  configPda: string;
  feeVault: string;
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.authority;
  // disc(8) + name(32) + description(128) + icon_uri(128) = 296
  const data = new Uint8Array(296);
  data.set(SET_CHANNEL_META_DISC, 0);
  data.set(params.name, 8);
  data.set(params.description, 40);
  data.set(params.iconUri, 168);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.channelMetaPda), role: AccountRole.WRITABLE },
      { address: address(params.channelPda), role: AccountRole.READONLY },
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
      { address: address(params.configPda), role: AccountRole.READONLY },
      { address: address(params.feeVault), role: AccountRole.WRITABLE },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
    ],
    data,
  };
}

export function buildUpdateChannelMetaInstruction(params: {
  channelMetaPda: string;
  channelPda: string;
  authority: string;
  name: Uint8Array; // 32 bytes
  description: Uint8Array; // 128 bytes
  iconUri: Uint8Array; // 128 bytes
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  // disc(8) + name(32) + description(128) + icon_uri(128) = 296
  const data = new Uint8Array(296);
  data.set(UPDATE_CHANNEL_META_DISC, 0);
  data.set(params.name, 8);
  data.set(params.description, 40);
  data.set(params.iconUri, 168);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.channelMetaPda), role: AccountRole.WRITABLE },
      { address: address(params.channelPda), role: AccountRole.READONLY },
      { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

// === Server Metadata ===

export function buildSetServerMetaInstruction(params: {
  serverMetaPda: string;
  serverPda: string;
  authority: string;
  description: Uint8Array; // 128 bytes
  iconUri: Uint8Array; // 128 bytes
  website: Uint8Array; // 128 bytes
  configPda: string;
  feeVault: string;
  adminPda?: string; // required if authority is not server owner
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.authority;
  // disc(8) + description(128) + icon_uri(128) + website(128) = 392
  const data = new Uint8Array(392);
  data.set(SET_SERVER_META_DISC, 0);
  data.set(params.description, 8);
  data.set(params.iconUri, 136);
  data.set(params.website, 264);

  const accounts: any[] = [
    { address: address(params.serverMetaPda), role: AccountRole.WRITABLE },
    { address: address(params.serverPda), role: AccountRole.READONLY },
    { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
    { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
    { address: address(params.configPda), role: AccountRole.READONLY },
    { address: address(params.feeVault), role: AccountRole.WRITABLE },
    { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
  ];
  if (params.adminPda) {
    accounts.push({ address: address(params.adminPda), role: AccountRole.READONLY });
  }

  return { programAddress: address(programId), accounts, data };
}

export function buildUpdateServerMetaInstruction(params: {
  serverMetaPda: string;
  serverPda: string;
  authority: string;
  description: Uint8Array; // 128 bytes
  iconUri: Uint8Array; // 128 bytes
  website: Uint8Array; // 128 bytes
  adminPda?: string; // required if authority is not server owner
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  // disc(8) + description(128) + icon_uri(128) + website(128) = 392
  const data = new Uint8Array(392);
  data.set(UPDATE_SERVER_META_DISC, 0);
  data.set(params.description, 8);
  data.set(params.iconUri, 136);
  data.set(params.website, 264);

  const accounts: any[] = [
    { address: address(params.serverMetaPda), role: AccountRole.WRITABLE },
    { address: address(params.serverPda), role: AccountRole.READONLY },
    { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
  ];
  if (params.adminPda) {
    accounts.push({ address: address(params.adminPda), role: AccountRole.READONLY });
  }

  return { programAddress: address(programId), accounts, data };
}

// === Permissions ===

export function buildGrantPermissionsInstruction(params: {
  adminRecordPda: string;
  serverPda: string;
  serverId: string;
  member: string;
  permissions: number;
  authority: string;
  authorityAdminPda?: string; // required if authority is not server owner
  payer?: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const payer = params.payer ?? params.authority;
  // disc(8) + _server_id(32) + _member(32) + permissions(4) = 76
  const data = new Uint8Array(76);
  data.set(GRANT_PERMISSIONS_DISC, 0);
  data.set(addressToBytes(params.serverId), 8);
  data.set(addressToBytes(params.member), 40);
  new DataView(data.buffer).setUint32(72, params.permissions, true);

  const accounts: any[] = [
    { address: address(params.adminRecordPda), role: AccountRole.WRITABLE },
    { address: address(params.serverPda), role: AccountRole.READONLY },
    { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
    { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
    { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
  ];
  if (params.authorityAdminPda) {
    accounts.push({ address: address(params.authorityAdminPda), role: AccountRole.READONLY });
  }

  return { programAddress: address(programId), accounts, data };
}

export function buildRevokePermissionsInstruction(params: {
  adminRecordPda: string;
  serverPda: string;
  serverId: string;
  member: string;
  authority: string;
  authorityAdminPda?: string; // required if authority is not server owner
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  // disc(8) + _server_id(32) + _member(32) = 72
  const data = new Uint8Array(72);
  data.set(REVOKE_PERMISSIONS_DISC, 0);
  data.set(addressToBytes(params.serverId), 8);
  data.set(addressToBytes(params.member), 40);

  const accounts: any[] = [
    { address: address(params.adminRecordPda), role: AccountRole.WRITABLE },
    { address: address(params.serverPda), role: AccountRole.READONLY },
    { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
  ];
  if (params.authorityAdminPda) {
    accounts.push({ address: address(params.authorityAdminPda), role: AccountRole.READONLY });
  }

  return { programAddress: address(programId), accounts, data };
}

// === Delete Profile ===

/**
 * Build a delete_profile instruction.
 * Closes the Profile PDA and UsernameLookup PDA, returning rent to owner.
 * remaining_accounts: [UsernameLookup PDA (mut)]
 */
export function buildDeleteProfileInstruction(params: {
  profilePda: string;
  owner: string;
  usernameLookupPda: string;
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const data = new Uint8Array(8);
  data.set(DELETE_PROFILE_DISC, 0);

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.profilePda), role: AccountRole.WRITABLE },
      { address: address(params.owner), role: AccountRole.WRITABLE_SIGNER },
      // remaining_accounts
      { address: address(params.usernameLookupPda), role: AccountRole.WRITABLE },
    ],
    data,
  };
}

// === Key Rewrapping (crypto recovery) ===

export function buildRewrapServerKeysInstruction(params: {
  serverPda: string;
  caller: string;
  callerMemberPda: string;
  targetMember: string;
  targetMemberPda: string;
  newKeyWraps: Uint8Array[];
  newKeyNonces: Uint8Array[]; // 24 bytes each
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const parts: Uint8Array[] = [];
  parts.push(REWRAP_SERVER_KEYS_DISC);
  // member: Pubkey
  parts.push(addressToBytes(params.targetMember));
  // Vec<Vec<u8>> new_key_wraps
  const kwLen = new Uint8Array(4);
  new DataView(kwLen.buffer).setUint32(0, params.newKeyWraps.length, true);
  parts.push(kwLen);
  for (const kw of params.newKeyWraps) {
    const innerLen = new Uint8Array(4);
    new DataView(innerLen.buffer).setUint32(0, kw.length, true);
    parts.push(innerLen);
    parts.push(kw);
  }
  // Vec<[u8; 24]> new_key_nonces
  const knLen = new Uint8Array(4);
  new DataView(knLen.buffer).setUint32(0, params.newKeyNonces.length, true);
  parts.push(knLen);
  for (const kn of params.newKeyNonces) { parts.push(kn); }

  const totalLen = parts.reduce((s, p) => s + p.length, 0);
  const data = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) { data.set(p, pos); pos += p.length; }

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.serverPda), role: AccountRole.READONLY },
      { address: address(params.caller), role: AccountRole.READONLY_SIGNER },
      { address: address(params.callerMemberPda), role: AccountRole.READONLY },
      { address: address(params.targetMemberPda), role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function buildRewrapChannelKeysInstruction(params: {
  channelPda: string;
  caller: string;
  callerMemberPda: string;
  targetMember: string;
  targetMemberPda: string;
  newKeyWraps: Uint8Array[];
  newKeyNonces: Uint8Array[]; // 24 bytes each
  programId?: string;
}): Instruction {
  const programId = params.programId ?? DEFAULT_PROGRAM_ID;
  const parts: Uint8Array[] = [];
  parts.push(REWRAP_CHANNEL_KEYS_DISC);
  parts.push(addressToBytes(params.targetMember));
  const kwLen = new Uint8Array(4);
  new DataView(kwLen.buffer).setUint32(0, params.newKeyWraps.length, true);
  parts.push(kwLen);
  for (const kw of params.newKeyWraps) {
    const innerLen = new Uint8Array(4);
    new DataView(innerLen.buffer).setUint32(0, kw.length, true);
    parts.push(innerLen);
    parts.push(kw);
  }
  const knLen = new Uint8Array(4);
  new DataView(knLen.buffer).setUint32(0, params.newKeyNonces.length, true);
  parts.push(knLen);
  for (const kn of params.newKeyNonces) { parts.push(kn); }

  const totalLen = parts.reduce((s, p) => s + p.length, 0);
  const data = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) { data.set(p, pos); pos += p.length; }

  return {
    programAddress: address(programId),
    accounts: [
      { address: address(params.channelPda), role: AccountRole.READONLY },
      { address: address(params.caller), role: AccountRole.READONLY_SIGNER },
      { address: address(params.callerMemberPda), role: AccountRole.READONLY },
      { address: address(params.targetMemberPda), role: AccountRole.WRITABLE },
    ],
    data,
  };
}
