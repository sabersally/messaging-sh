// Instruction builders
export {
  // Platform
  buildInitializeConfigInstruction,
  buildUpdateConfigInstruction,
  buildUpgradeConfigInstruction,
  // Identity
  buildRegisterInstruction,
  buildUpdateEncryptionKeyInstruction,
  buildDeregisterInstruction,
  buildSetMinFeeInstruction,
  // Profiles
  buildSetProfileInstruction,
  buildUpdateProfileInstruction,
  buildUpdatePrincipalInstruction,
  buildDeleteProfileInstruction,
  buildRewrapServerKeysInstruction,
  buildRewrapChannelKeysInstruction,
  // DMs
  buildSendMessageInstruction,
  // Servers
  buildCreateServerInstruction,
  buildInviteToServerInstruction,
  buildRemoveServerMemberInstruction,
  buildLeaveServerInstruction,
  buildUpdateServerInstruction,
  buildCloseServerInstruction,
  // Channels
  buildCreateChannelInstruction,
  buildSendChannelMessageInstruction,
  buildAddChannelMembersInstruction,
  buildRemoveChannelMemberInstruction,
  buildCloseChannelInstruction,
  // Channel Metadata
  buildSetChannelMetaInstruction,
  buildUpdateChannelMetaInstruction,
  // Server Metadata
  buildSetServerMetaInstruction,
  buildUpdateServerMetaInstruction,
  // Permissions
  buildGrantPermissionsInstruction,
  buildRevokePermissionsInstruction,

  // Helpers
  encodeFixedString,
  computeUsernameHash,
} from "./instructions";

// PDA derivation
export {
  deriveConfigPda,
  deriveRegistryPda,
  deriveServerPda,
  deriveServerMemberPda,
  deriveChannelPda,
  deriveChannelMemberPda,
  deriveProfilePda,
  deriveUsernameLookupPda,
  deriveChannelMetaPda,
  deriveServerMetaPda,
  deriveServerAdminPda,

} from "./pda";

// Registry lookup
export { lookupEncryptionKey } from "./registry";

// Key management
export { loadOrGenerateEncryptionKeypair } from "./keys";

// Crypto
export {
  convertEd25519ToX25519,
  encrypt,
  decrypt,
  decryptRaw,
  encodeMessage,
  decodeMessage,
} from "./crypto";

// Events
export { parseMessageSentEvents, parseChannelMessageSentEvents } from "./events";

// Account deserialization
export {
  deserializePlatformConfig,
  deserializeEncryptionRegistry,
  deserializeServer,
  deserializeServerMember,
  deserializeChannel,
  deserializeChannelMember,
  deserializeProfile,
  deserializeChannelMeta,
  deserializeServerMeta,
  deserializeServerAdmin,

  ACCOUNT_DISCRIMINATORS,
  EVENT_DISCRIMINATORS,
} from "./accounts";
export type {
  PlatformConfigAccount,
  EncryptionRegistryAccount,
  ServerAccount,
  ServerMemberAccount,
  ChannelAccount,
  ChannelMemberAccount,
  KeyWrapData,
  ProfileAccount,
  ChannelMetaAccount,
  ServerMetaAccount,
  ServerAdminAccount,

} from "./accounts";

// Types
export type {
  EncryptedPayload,
  DecodedMessage,
  MessageSentEvent,
  ChannelMessageSentEvent,
  Message,
  ChannelMessage,
  KeyWrap,
  ServerInfo,
  ChannelInfo,
} from "./types";
export { ChannelType, Role, Permission } from "./types";

// Convenience class
export { MessagingClient } from "./messenger";
export type {
  MessagingClientConfig,
  SelfCustodyConfig,
  ExternalSignerConfig,
  ExternalSignerFn,
  TxOptions,
} from "./messenger";

// Backward compat aliases (v2.x → v3.x migration)
export { MessagingClient as SolanaMessenger } from "./messenger";
