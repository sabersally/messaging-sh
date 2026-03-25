export interface EncryptedPayload {
  ciphertext: Uint8Array;
  nonce: Uint8Array;
}

export interface DecodedMessage {
  flags: number;
  messageId: Uint8Array;
  chunkIndex: number;
  totalChunks: number;
  payload: Uint8Array;
}

export interface MessageSentEvent {
  sender: string;
  recipient: string;
  ciphertext: Uint8Array;
  nonce: Uint8Array;
  timestamp: number;
  txSignature?: string;
}

export interface ChannelMessageSentEvent {
  sender: string;
  channelId: string;
  version: number;
  keyVersion: number;
  ciphertext: Uint8Array;
  nonce: Uint8Array;
  timestamp: number;
  txSignature?: string;
}

export interface Message {
  sender: string;
  recipient: string;
  text: string;
  timestamp: number;
  messageId: Uint8Array;
  txSignatures: string[];
}

export interface ChannelMessage {
  sender: string;
  channelId: string;
  version: number;
  keyVersion: number;
  text: string;
  timestamp: number;
  txSignature: string;
}

export interface KeyWrap {
  version: number;
  wrappedKey: Uint8Array;
  nonce: Uint8Array; // 24 bytes
}

export enum ChannelType {
  Private = 0,
  Public = 1,
}

export enum Role {
  Member = 0,
  Admin = 1,
  Owner = 2,
}

export interface ServerInfo {
  serverId: string;
  owner: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface ChannelInfo {
  channelId: string;
  serverId: string | null;
  creator: string;
  version: number;
  channelType: ChannelType;
  members: string[];
  createdAt: number;
  updatedAt: number;
}

export const Permission = {
  MANAGE_CHANNELS: 1,
  MANAGE_MEMBERS: 2,
  MANAGE_SERVER: 4,
  MANAGE_ROLES: 8,
  SEND_MESSAGES: 16,
  ALL: 0xFFFF,
} as const;
