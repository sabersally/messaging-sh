/**
 * Account deserialization for on-chain messaging.sh accounts.
 *
 * All accounts use Anchor's 8-byte discriminator prefix followed by Borsh-serialized data.
 * Use these to deserialize raw account data from `getAccountInfo` or `getProgramAccounts`.
 */

import { getBase58Decoder } from "@solana/kit";

// ========== Discriminators ==========

export const ACCOUNT_DISCRIMINATORS = {
  PlatformConfig: new Uint8Array([160, 78, 128, 0, 248, 83, 230, 160]),
  EncryptionRegistry: new Uint8Array([31, 162, 56, 95, 28, 173, 31, 241]),
  Server: new Uint8Array([223, 180, 197, 231, 0, 32, 32, 144]),
  ServerMember: new Uint8Array([229, 244, 106, 111, 90, 132, 201, 229]),
  Channel: new Uint8Array([49, 159, 99, 106, 220, 87, 219, 88]),
  ChannelMember: new Uint8Array([165, 1, 218, 177, 114, 130, 205, 10]),
  Profile: new Uint8Array([184, 101, 165, 188, 95, 63, 127, 188]),
  ChannelMeta: new Uint8Array([40, 109, 247, 198, 79, 121, 252, 126]),
  ServerMeta: new Uint8Array([232, 187, 181, 143, 119, 100, 12, 15]),
  ServerAdmin: new Uint8Array([37, 182, 210, 26, 219, 78, 211, 14]),
  ServerBan: new Uint8Array([207, 69, 245, 211, 209, 160, 248, 116]),
};

export const EVENT_DISCRIMINATORS = {
  MessageSent: new Uint8Array([116, 70, 224, 76, 128, 28, 110, 55]),
  ChannelMessageSent: new Uint8Array([23, 103, 47, 159, 211, 231, 87, 34]),
};

// ========== Types ==========

export interface PlatformConfigAccount {
  authority: string;
  feeVault: string;
  protocolFee: bigint;
  updatedAt: number;
  serverCreationFee: bigint;
  channelCreationFee: bigint;
  metadataFee: bigint;
}

export interface EncryptionRegistryAccount {
  owner: string;
  encryptionKey: string;
  minFee: bigint;
  createdAt: number;
  updatedAt: number;
}

export interface ServerAccount {
  serverId: string;
  owner: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface ServerMemberAccount {
  serverId: string;
  member: string;
  role: number; // 0=Member, 1=Admin, 2=Owner
  keyWraps: KeyWrapData[];
  joinedAt: number;
}

export interface ChannelAccount {
  channelId: string;
  serverId: string | null;
  creator: string;
  version: number;
  channelType: number; // 0=Private, 1=Public
  members: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ChannelMemberAccount {
  channelId: string;
  member: string;
  keyWraps: KeyWrapData[];
  joinedAt: number;
}

export interface KeyWrapData {
  version: number;
  wrappedKey: Uint8Array;
  nonce: Uint8Array; // 24 bytes
}

export interface ProfileAccount {
  username: string;
  /** The human/org wallet controlling this agent. null = human account. */
  principal: string | null;
  /** URI to off-chain metadata JSON (display name, avatar, capabilities, endpoints). */
  metadataUri: string;
  createdAt: number;
  updatedAt: number;
}

export interface ChannelMetaAccount {
  channelId: string;
  name: string;
  description: string;
  iconUri: string;
  updatedAt: number;
}

export interface ServerMetaAccount {
  serverId: string;
  description: string;
  iconUri: string;
  website: string;
  updatedAt: number;
}

export interface ServerAdminAccount {
  serverId: string;
  member: string;
  permissions: number;
  grantedBy: string;
  grantedAt: number;
}

export interface ServerBanAccount {
  serverId: string;
  member: string;
  bannedBy: string;
  bannedAt: number;
  reason: string;
}

// ========== Helpers ==========

function pubkeyToAddress(data: Uint8Array, offset: number): string {
  const decoder = getBase58Decoder();
  return decoder.decode(data.subarray(offset, offset + 32));
}

function readU8(data: Uint8Array, offset: number): number {
  return data[offset];
}

function readU32LE(data: Uint8Array, offset: number): number {
  return data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | ((data[offset + 3] << 24) >>> 0);
}

function readU64LE(data: Uint8Array, offset: number): bigint {
  const lo = BigInt(data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | ((data[offset + 3] << 24) >>> 0));
  const hi = BigInt(data[offset + 4] | (data[offset + 5] << 8) | (data[offset + 6] << 16) | ((data[offset + 7] << 24) >>> 0));
  return (hi << 32n) | (lo & 0xFFFFFFFFn);
}

function readI64LE(data: Uint8Array, offset: number): number {
  const lo = data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | ((data[offset + 3] << 24) >>> 0);
  const hi = data[offset + 4] | (data[offset + 5] << 8) | (data[offset + 6] << 16) | ((data[offset + 7] << 24) >>> 0);
  return lo + hi * 0x100000000;
}

function readKeyWraps(data: Uint8Array, offset: number): { wraps: KeyWrapData[]; bytesRead: number } {
  const count = readU32LE(data, offset);
  let pos = offset + 4;
  const wraps: KeyWrapData[] = [];

  for (let i = 0; i < count; i++) {
    const version = readU32LE(data, pos); pos += 4;
    const keyLen = readU32LE(data, pos); pos += 4;
    const wrappedKey = new Uint8Array(data.subarray(pos, pos + keyLen)); pos += keyLen;
    const nonce = new Uint8Array(data.subarray(pos, pos + 24)); pos += 24;
    wraps.push({ version, wrappedKey, nonce });
  }

  return { wraps, bytesRead: pos - offset };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function readFixedString(data: Uint8Array, offset: number, length: number): string {
  const bytes = data.subarray(offset, offset + length);
  const nullIdx = bytes.indexOf(0);
  return new TextDecoder().decode(nullIdx >= 0 ? bytes.subarray(0, nullIdx) : bytes);
}

// ========== Deserializers ==========

/**
 * Deserialize a PlatformConfig account from raw account data.
 */
export function deserializePlatformConfig(data: Uint8Array): PlatformConfigAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.PlatformConfig)) {
    throw new Error("Invalid PlatformConfig discriminator");
  }
  return {
    authority: pubkeyToAddress(data, 8),
    feeVault: pubkeyToAddress(data, 40),
    protocolFee: readU64LE(data, 72),
    updatedAt: readI64LE(data, 80),
    serverCreationFee: data.length >= 96 ? readU64LE(data, 88) : 0n,
    channelCreationFee: data.length >= 104 ? readU64LE(data, 96) : 0n,
    metadataFee: data.length >= 112 ? readU64LE(data, 104) : 0n,
  };
}

/**
 * Deserialize an EncryptionRegistry account from raw account data.
 */
export function deserializeEncryptionRegistry(data: Uint8Array): EncryptionRegistryAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.EncryptionRegistry)) {
    throw new Error("Invalid EncryptionRegistry discriminator");
  }
  return {
    owner: pubkeyToAddress(data, 8),
    encryptionKey: pubkeyToAddress(data, 40),
    minFee: readU64LE(data, 72),
    createdAt: readI64LE(data, 80),
    updatedAt: readI64LE(data, 88),
  };
}

/**
 * Deserialize a Server account from raw account data.
 */
export function deserializeServer(data: Uint8Array): ServerAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.Server)) {
    throw new Error("Invalid Server discriminator");
  }
  // Layout: disc(8) + server_id(32) + owner(32) + name(32) + created_at(8) + updated_at(8)
  const nameBytes = data.subarray(72, 104);
  const nullIdx = nameBytes.indexOf(0);
  const name = new TextDecoder().decode(nullIdx >= 0 ? nameBytes.subarray(0, nullIdx) : nameBytes);

  return {
    serverId: pubkeyToAddress(data, 8),
    owner: pubkeyToAddress(data, 40),
    name,
    createdAt: readI64LE(data, 104),
    updatedAt: readI64LE(data, 112),
  };
}

/**
 * Deserialize a ServerMember account from raw account data.
 */
export function deserializeServerMember(data: Uint8Array): ServerMemberAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.ServerMember)) {
    throw new Error("Invalid ServerMember discriminator");
  }
  const role = readU8(data, 72);
  const { wraps } = readKeyWraps(data, 73);
  const wrapBytes = wraps.reduce((s, w) => s + 4 + 4 + w.wrappedKey.length + 24, 4);

  return {
    serverId: pubkeyToAddress(data, 8),
    member: pubkeyToAddress(data, 40),
    role,
    keyWraps: wraps,
    joinedAt: readI64LE(data, 73 + wrapBytes),
  };
}

/**
 * Deserialize a Channel account from raw account data.
 */
export function deserializeChannel(data: Uint8Array): ChannelAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.Channel)) {
    throw new Error("Invalid Channel discriminator");
  }
  let offset = 8;
  const channelId = pubkeyToAddress(data, offset); offset += 32;

  // Option<Pubkey> server_id — Borsh: 0 for None (1 byte), 1 + 32 bytes for Some
  let serverId: string | null = null;
  const serverIdTag = readU8(data, offset); offset += 1;
  if (serverIdTag === 1) {
    serverId = pubkeyToAddress(data, offset);
    offset += 32;
  }

  const creator = pubkeyToAddress(data, offset); offset += 32;
  const version = readU32LE(data, offset); offset += 4;
  const channelType = readU8(data, offset); offset += 1;

  // Vec<Pubkey> members
  const memberCount = readU32LE(data, offset); offset += 4;
  const members: string[] = [];
  for (let i = 0; i < memberCount; i++) {
    members.push(pubkeyToAddress(data, offset));
    offset += 32;
  }

  const createdAt = readI64LE(data, offset); offset += 8;
  const updatedAt = readI64LE(data, offset);

  return { channelId, serverId, creator, version, channelType, members, createdAt, updatedAt };
}

/**
 * Deserialize a ChannelMember account from raw account data.
 */
export function deserializeChannelMember(data: Uint8Array): ChannelMemberAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.ChannelMember)) {
    throw new Error("Invalid ChannelMember discriminator");
  }
  const channelId = pubkeyToAddress(data, 8);
  const member = pubkeyToAddress(data, 40);
  const { wraps } = readKeyWraps(data, 72);
  const wrapBytes = wraps.reduce((s, w) => s + 4 + 4 + w.wrappedKey.length + 24, 4);
  const joinedAt = readI64LE(data, 72 + wrapBytes);

  return { channelId, member, keyWraps: wraps, joinedAt };
}

/**
 * Deserialize a Profile account from raw account data.
 * Layout: disc(8) + username(32) + Option<Pubkey> principal(1 or 33) + Vec<u8> metadata_uri(4+len) + created_at(8) + updated_at(8)
 */
export function deserializeProfile(data: Uint8Array): ProfileAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.Profile)) {
    throw new Error("Invalid Profile discriminator");
  }
  let offset = 8;

  // username: [u8; 32]
  const username = readFixedString(data, offset, 32);
  offset += 32;

  // principal: Option<Pubkey>
  const hasPrincipal = data[offset] === 1;
  offset += 1;
  let principal: string | null = null;
  if (hasPrincipal) {
    principal = pubkeyToAddress(data, offset);
    offset += 32;
  }

  // metadata_uri: Vec<u8>
  const uriLen = new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0, true);
  offset += 4;
  const metadataUri = new TextDecoder().decode(data.subarray(offset, offset + uriLen));
  offset += uriLen;

  // created_at: i64
  const createdAt = readI64LE(data, offset);
  offset += 8;
  // updated_at: i64
  const updatedAt = readI64LE(data, offset);

  return { username, principal, metadataUri, createdAt, updatedAt };
}

/**
 * Deserialize a ChannelMeta account from raw account data.
 * Layout: disc(8) + channel_id(32) + name(32) + description(128) + icon_uri(128) + updated_at(8) = 336
 */
export function deserializeChannelMeta(data: Uint8Array): ChannelMetaAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.ChannelMeta)) {
    throw new Error("Invalid ChannelMeta discriminator");
  }
  return {
    channelId: pubkeyToAddress(data, 8),
    name: readFixedString(data, 40, 32),
    description: readFixedString(data, 72, 128),
    iconUri: readFixedString(data, 200, 128),
    updatedAt: readI64LE(data, 328),
  };
}

/**
 * Deserialize a ServerMeta account from raw account data.
 * Layout: disc(8) + server_id(32) + description(128) + icon_uri(128) + website(128) + updated_at(8) = 432
 */
export function deserializeServerMeta(data: Uint8Array): ServerMetaAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.ServerMeta)) {
    throw new Error("Invalid ServerMeta discriminator");
  }
  return {
    serverId: pubkeyToAddress(data, 8),
    description: readFixedString(data, 40, 128),
    iconUri: readFixedString(data, 168, 128),
    website: readFixedString(data, 296, 128),
    updatedAt: readI64LE(data, 424),
  };
}

/**
 * Deserialize a ServerAdmin account from raw account data.
 * Layout: disc(8) + server_id(32) + member(32) + permissions(4) + granted_by(32) + granted_at(8) = 116
 */
export function deserializeServerAdmin(data: Uint8Array): ServerAdminAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.ServerAdmin)) {
    throw new Error("Invalid ServerAdmin discriminator");
  }
  return {
    serverId: pubkeyToAddress(data, 8),
    member: pubkeyToAddress(data, 40),
    permissions: readU32LE(data, 72),
    grantedBy: pubkeyToAddress(data, 76),
    grantedAt: readI64LE(data, 108),
  };
}

/**
 * Deserialize a ServerBan account from raw account data.
 * Layout: disc(8) + server_id(32) + member(32) + banned_by(32) + banned_at(8) + reason(64) = 176
 */
export function deserializeServerBan(data: Uint8Array): ServerBanAccount {
  if (!bytesEqual(data.subarray(0, 8), ACCOUNT_DISCRIMINATORS.ServerBan)) {
    throw new Error("Invalid ServerBan discriminator");
  }
  return {
    serverId: pubkeyToAddress(data, 8),
    member: pubkeyToAddress(data, 40),
    bannedBy: pubkeyToAddress(data, 72),
    bannedAt: readI64LE(data, 104),
    reason: readFixedString(data, 112, 64),
  };
}
