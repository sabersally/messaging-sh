import {
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  address,
  getAddressDecoder,
  pipe,
  createTransactionMessage,
  setTransactionMessageFeePayer,
  appendTransactionMessageInstruction,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  getSignatureFromTransaction,
  sendAndConfirmTransactionFactory,
  createKeyPairSignerFromBytes,
  generateKeyPair,
  getAddressFromPublicKey,
} from "@solana/kit";
import type { KeyPairSigner } from "@solana/kit";
import { createHelius } from "helius-sdk";
import { encrypt, decryptRaw, encodeMessage, decodeMessage, convertEd25519ToX25519 } from "./crypto";
import { parseMessageSentEvents, parseChannelMessageSentEvents } from "./events";
import { Message, MessageSentEvent, ChannelMessage, ChannelMessageSentEvent, ChannelType } from "./types";
import { addressToBytes, hexEncode, bytesToBase58 } from "./utils";
import nacl from "tweetnacl";
import {
  buildSendMessageInstruction,
  buildRegisterInstruction,
  buildUpdateEncryptionKeyInstruction,
  buildDeregisterInstruction,
  buildSetMinFeeInstruction,
  buildCreateServerInstruction,
  buildInviteToServerInstruction,
  buildRemoveServerMemberInstruction,
  buildLeaveServerInstruction,
  buildUpdateServerInstruction,
  buildCloseServerInstruction,
  buildCreateChannelInstruction,
  buildSendChannelMessageInstruction,
  buildAddChannelMembersInstruction,
  buildRemoveChannelMemberInstruction,
  buildCloseChannelInstruction,
  buildUpgradeConfigInstruction,
  buildSetProfileInstruction,
  buildUpdateProfileInstruction,
  buildUpdatePrincipalInstruction,
  buildDeleteProfileInstruction,
  buildRewrapServerKeysInstruction,
  buildRewrapChannelKeysInstruction,
  buildSetChannelMetaInstruction,
  buildUpdateChannelMetaInstruction,
  buildSetServerMetaInstruction,
  buildUpdateServerMetaInstruction,
  buildGrantPermissionsInstruction,
  buildRevokePermissionsInstruction,

  encodeFixedString,
  computeUsernameHash,
} from "./instructions";
import {
  deserializeServer,
  deserializeServerMember,
  deserializeChannel,
  deserializeChannelMember,
  deserializeProfile,
  deserializeChannelMeta,
  deserializeServerMeta,
  deserializeServerAdmin,
  deserializeServerBan,
  ACCOUNT_DISCRIMINATORS,
} from "./accounts";
import type {
  ServerAccount,
  ServerMemberAccount,
  ChannelAccount,
  ChannelMemberAccount,
  ProfileAccount,
  ChannelMetaAccount,
  ServerMetaAccount,
  ServerAdminAccount,
  ServerBanAccount,
} from "./accounts";
import {
  deriveRegistryPda,
  deriveConfigPda,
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
import { lookupEncryptionKey } from "./registry";
import { loadOrGenerateEncryptionKeypair } from "./keys";
import { homedir } from "os";
import { join } from "path";

const DEFAULT_PROGRAM_ID = "msg1HUokizeZS27dAb4fRZzBeBCnFJ3aYZKuZNhd1Pb";

export type ExternalSignerFn = (
  unsignedTx: Uint8Array,
  recentBlockhash: string,
  feePayer: string,
) => Promise<Uint8Array>;

export interface SelfCustodyConfig {
  apiKey: string;
  network?: "mainnet" | "devnet";
  keypair: Uint8Array;
  programId?: string;
  keysDir?: string;
  /** Pass encryption keypair directly (skips filesystem). 64-byte Ed25519 secret key. */
  encryptionKeypair?: Uint8Array;
}

export interface ExternalSignerConfig {
  apiKey: string;
  network?: "mainnet" | "devnet";
  walletAddress: string;
  signer: ExternalSignerFn;
  programId?: string;
  keysDir?: string;
  /** Pass encryption keypair directly (skips filesystem). 64-byte Ed25519 secret key. */
  encryptionKeypair?: Uint8Array;
}

export type MessagingClientConfig = SelfCustodyConfig | ExternalSignerConfig;

/** Options for transaction-sending methods. */
export interface TxOptions {
  /** Alternative fee payer address. When provided, this account pays for the transaction instead of the signer. */
  payer?: string;
}

function isSelfCustody(config: MessagingClientConfig): config is SelfCustodyConfig {
  return "keypair" in config;
}

export class MessagingClient {
  private rpc: ReturnType<typeof createSolanaRpc>;
  private rpcSubscriptions: ReturnType<typeof createSolanaRpcSubscriptions> | null = null;
  private helius: ReturnType<typeof createHelius>;
  private programId: string;
  private rpcUrl: string;
  private keysDir: string;
  private providedEncryptionKeypair: Uint8Array | null = null;
  private encryptionKeypair: { publicKey: Uint8Array; secretKey: Uint8Array } | null = null;
  private initialized = false;
  private configPda: string | null = null;
  private feeVault: string | null = null;

  private signerPromise: Promise<KeyPairSigner> | null = null;
  private keypairBytes: Uint8Array | null = null;
  private externalSigner: ExternalSignerFn | null = null;
  private _walletAddress: string | null = null;

  constructor(config: MessagingClientConfig) {
    const network = config.network ?? "mainnet";
    if (network !== "mainnet" && network !== "devnet") {
      throw new Error(`Invalid network "${network}". Must be "mainnet" or "devnet".`);
    }
    const subdomain = network === "devnet" ? "devnet" : "mainnet";
    this.rpcUrl = `https://${subdomain}.helius-rpc.com/?api-key=${config.apiKey}`;
    this.rpc = createSolanaRpc(this.rpcUrl as any);
    this.helius = createHelius({ apiKey: config.apiKey, network });
    this.programId = config.programId ?? DEFAULT_PROGRAM_ID;
    this.keysDir = config.keysDir ?? join(homedir(), ".messaging.sh", "keys");
    this.providedEncryptionKeypair = config.encryptionKeypair ?? null;

    if (isSelfCustody(config)) {
      this.keypairBytes = config.keypair;
      this.signerPromise = createKeyPairSignerFromBytes(config.keypair);
    } else {
      this._walletAddress = config.walletAddress;
      this.externalSigner = config.signer;
    }
  }

  async init(options?: TxOptions): Promise<{ encryptionAddress: string; status: "registered" | "already_registered" | "updated" }> {
    const myAddress = await this.getAddress();
    const { getBase58Decoder } = await import("@solana/kit");
    const decoder = getBase58Decoder();

    if (this.providedEncryptionKeypair) {
      // In-memory keypair (serverless / no filesystem)
      const sk = this.providedEncryptionKeypair;
      const pk = sk.length === 64 ? sk.subarray(32) : sk;
      this.encryptionKeypair = { publicKey: pk, secretKey: sk };
    } else {
      const result = loadOrGenerateEncryptionKeypair(myAddress, this.keysDir);
      this.encryptionKeypair = { publicKey: result.publicKey, secretKey: result.secretKey };
    }
    const encryptionAddress = decoder.decode(this.encryptionKeypair.publicKey);

    const onChainKey = await lookupEncryptionKey(this.rpc, myAddress, this.programId);
    let status: "registered" | "already_registered" | "updated";

    if (onChainKey === encryptionAddress) {
      status = "already_registered";
    } else if (onChainKey === null) {
      await this.register(this.encryptionKeypair.publicKey, options);
      status = "registered";
    } else {
      await this.updateEncryptionKey(this.encryptionKeypair.publicKey, options);
      status = "updated";
    }

    this.configPda = await deriveConfigPda(this.programId);
    try {
      const configAccount = await this.rpc.getAccountInfo(address(this.configPda), { encoding: "base64" }).send();
      if (configAccount.value) {
        const data = Buffer.from(configAccount.value.data[0] as unknown as string, "base64");
        const { getBase58Decoder: getDec } = await import("@solana/kit");
        this.feeVault = getDec().decode(data.subarray(40, 72));
      }
    } catch {}

    this.initialized = true;
    return { encryptionAddress, status };
  }

  /**
   * Generate a new encryption keypair. Use this to create a keypair once,
   * then store the 64-byte secretKey and pass it as `encryptionKeypair` in config.
   * Useful for serverless deployments where filesystem is unavailable.
   */
  static generateEncryptionKeypair(): { publicKey: Uint8Array; secretKey: Uint8Array } {
    return nacl.sign.keyPair();
  }

  getEncryptionSecretKey(): Uint8Array {
    if (!this.encryptionKeypair) throw new Error("Not initialized. Call init() first.");
    return this.encryptionKeypair.secretKey;
  }

  getEncryptionPublicKey(): Uint8Array {
    if (!this.encryptionKeypair) throw new Error("Not initialized. Call init() first.");
    return this.encryptionKeypair.publicKey;
  }

  async getAddress(): Promise<string> {
    if (this._walletAddress) return this._walletAddress;
    const signer = await this.signerPromise!;
    return signer.address;
  }

  private isExternalSigner(): boolean {
    return this.externalSigner !== null;
  }

  // ========== DMs ==========

  async send(recipient: string, message: string, encryptionPubkey?: Uint8Array, options?: TxOptions): Promise<string[]> {
    const myAddress = await this.getAddress();
    const chunks = encodeMessage(message);

    let encryptToBytes: Uint8Array;
    if (encryptionPubkey) {
      encryptToBytes = encryptionPubkey;
    } else {
      const lookedUp = await lookupEncryptionKey(this.rpc, recipient, this.programId);
      if (!lookedUp) throw new Error(`Recipient ${recipient} not registered.`);
      encryptToBytes = addressToBytes(lookedUp);
    }

    // Use encryption keypair (NOT wallet keypair) for encryption.
    // The recipient will look up our encryption public key from the registry to decrypt.
    const encryptionSecretKey = this.encryptionKeypair?.secretKey ?? this.keypairBytes;
    if (!encryptionSecretKey) throw new Error("No encryption key. Call init() first.");
    if (!this.configPda || !this.feeVault) throw new Error("Platform config not loaded. Call init() first.");

    const recipientRegistryPda = await deriveRegistryPda(recipient, this.programId);
    const signatures: string[] = [];

    for (const chunk of chunks) {
      const { ciphertext, nonce } = encrypt(chunk, encryptionSecretKey, encryptToBytes);
      const ix = buildSendMessageInstruction({
        sender: myAddress, recipient, ciphertext, nonce,
        configPda: this.configPda, feeVault: this.feeVault,
        recipientRegistryPda, payer: options?.payer, programId: this.programId,
      });
      if (this.signerPromise) {
        const signer = await this.signerPromise;
        if (!options?.payer) {
          ix.accounts[0] = { ...ix.accounts[0], signer }; // payer = sender
        }
        ix.accounts[1] = { ...ix.accounts[1], signer }; // sender
      }
      signatures.push(await this.sendInstruction(ix, options?.payer));
    }
    return signatures;
  }

  async read(options?: { since?: number; limit?: number }): Promise<Message[]> {
    const myAddress = await this.getAddress();
    const limit = options?.limit ?? 100;
    const since = options?.since ?? 0;
    // Search by recipient wallet address — DM txs include recipient as a writable account
    const searchAddr = address(myAddress);

    let allSignatures: Array<{ signature: string; blockTime?: number | null }> = [];
    let before: string | undefined;

    while (allSignatures.length < limit * 10) {
      const result = await this.rpc.getSignaturesForAddress(searchAddr, {
        before: before as any, limit: 1000,
      }).send();
      if (result.length === 0) break;
      for (const s of result) {
        allSignatures.push({ signature: s.signature, blockTime: s.blockTime != null ? Number(s.blockTime) : null });
      }
      before = result[result.length - 1].signature;
      if (result.length < 1000) break;
    }

    if (since > 0) allSignatures = allSignatures.filter(s => s.blockTime && s.blockTime > since);

    const messages: MessageSentEvent[] = [];
    for (let i = 0; i < allSignatures.length; i += 20) {
      const batch = allSignatures.slice(i, i + 20);
      for (const sig of batch) {
        const tx = await this.rpc.getTransaction(sig.signature as any, {
          encoding: "json" as const, maxSupportedTransactionVersion: 0,
        }).send();
        if (!tx?.meta?.logMessages) continue;
        const events = parseMessageSentEvents(tx.meta.logMessages as string[]);
        for (const event of events) {
          if (event.recipient === myAddress) {
            event.txSignature = sig.signature;
            messages.push(event);
          }
        }
        if (messages.length >= limit) break;
      }
      if (messages.length >= limit) break;
    }
    return this.reassembleMessages(messages.slice(0, limit));
  }

  async listen(callback: (msg: Message) => void): Promise<() => void> {
    const myAddress = await this.getAddress();
    const programAddr = address(this.programId);
    const subscriptions = this.getSubscriptions();
    const chunkBuffer = new Map<string, { events: MessageSentEvent[]; totalChunks: number }>();
    let aborted = false;
    const abortController = new AbortController();

    const processLogs = async () => {
      const subscription = await subscriptions
        .logsNotifications({ mentions: [programAddr] }, { commitment: "confirmed" })
        .subscribe({ abortSignal: abortController.signal });
      for await (const notification of subscription) {
        if (aborted) break;
        const logInfo = notification.value;
        if (logInfo.err) continue;
        const events = parseMessageSentEvents(logInfo.logs as string[]);
        for (const event of events) {
          if (event.recipient !== myAddress) continue;
          event.txSignature = notification.value.signature;
          try {
            const rawFrame = await this.decryptToBytes(event);
            if (!rawFrame) continue;
            const decoded = decodeMessage(rawFrame);
            const msgIdHex = hexEncode(decoded.messageId);
            if (decoded.totalChunks === 1) {
              callback({
                sender: event.sender, recipient: event.recipient,
                text: new TextDecoder().decode(decoded.payload),
                timestamp: event.timestamp, messageId: decoded.messageId,
                txSignatures: [event.txSignature || ""],
              });
            } else {
              if (!chunkBuffer.has(msgIdHex)) chunkBuffer.set(msgIdHex, { events: [], totalChunks: decoded.totalChunks });
              const buf = chunkBuffer.get(msgIdHex)!;
              buf.events.push(event);
              if (buf.events.length === buf.totalChunks) {
                const assembled = await this.assembleChunks(buf.events);
                if (assembled) callback(assembled);
                chunkBuffer.delete(msgIdHex);
              }
            }
          } catch {}
        }
      }
    };

    processLogs().catch(() => {});
    return () => { aborted = true; abortController.abort(); };
  }

  // ========== Identity ==========

  async register(encryptionPubkey: Uint8Array, options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const registryPda = await deriveRegistryPda(myAddress, this.programId);
    const ix = buildRegisterInstruction({ owner: myAddress, encryptionPubkey, registryPda, payer: options?.payer, programId: this.programId });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[1] = { ...ix.accounts[1], signer }; // payer
      }
      ix.accounts[2] = { ...ix.accounts[2], signer }; // owner
    }
    return this.sendInstruction(ix, options?.payer);
  }

  async updateEncryptionKey(newEncryptionPubkey: Uint8Array, options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const registryPda = await deriveRegistryPda(myAddress, this.programId);
    const ix = buildUpdateEncryptionKeyInstruction({ owner: myAddress, newEncryptionPubkey, registryPda, programId: this.programId });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // owner
    }
    return this.sendInstruction(ix, options?.payer);
  }

  async deregister(options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const registryPda = await deriveRegistryPda(myAddress, this.programId);
    const ix = buildDeregisterInstruction({ owner: myAddress, registryPda, programId: this.programId });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // owner
    }
    return this.sendInstruction(ix, options?.payer);
  }

  async setMinFee(minFee: number, options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const registryPda = await deriveRegistryPda(myAddress, this.programId);
    const ix = buildSetMinFeeInstruction({ owner: myAddress, registryPda, minFee: BigInt(minFee), programId: this.programId });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // owner
    }
    return this.sendInstruction(ix, options?.payer);
  }

  async lookupEncryptionKey(walletAddress: string): Promise<string | null> {
    return lookupEncryptionKey(this.rpc, walletAddress, this.programId);
  }

  // ========== Servers ==========

  async createServer(name: string, options?: TxOptions): Promise<{ serverId: string; serverPda: string; signature: string }> {
    const myAddress = await this.getAddress();
    if (!this.encryptionKeypair) throw new Error("Not initialized. Call init() first.");

    // Generate server ID from a new keypair
    const serverKeypair = await generateKeyPair();
    const serverId = await getAddressFromPublicKey(serverKeypair.publicKey);
    const serverPda = await deriveServerPda(serverId, this.programId);
    const ownerMemberPda = await deriveServerMemberPda(serverId, myAddress, this.programId);

    // Generate server key and wrap for owner
    const serverKey = nacl.randomBytes(32);
    const senderX = this.getX25519SecretKey();
    const ownerX = this.getX25519PublicKey();
    const keyNonce = nacl.randomBytes(24);
    const keyWrap = nacl.box(serverKey, keyNonce, ownerX, senderX);

    // Encode name as 32 bytes
    const nameBytes = new Uint8Array(32);
    const encoded = new TextEncoder().encode(name.slice(0, 32));
    nameBytes.set(encoded);

    if (!this.configPda || !this.feeVault) throw new Error("Platform config not loaded. Call init() first.");
    const ix = buildCreateServerInstruction({
      creator: myAddress, serverPda, serverId,
      name: nameBytes,
      ownerKeyWrap: keyWrap, ownerKeyNonce: keyNonce,
      ownerServerMemberPda: ownerMemberPda,
      configPda: this.configPda, feeVault: this.feeVault,
      payer: options?.payer, programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[1] = { ...ix.accounts[1], signer }; // payer
      }
      ix.accounts[2] = { ...ix.accounts[2], signer }; // creator
    }

    const signature = await this.sendInstruction(ix, options?.payer);
    return { serverId, serverPda, signature };
  }

  async inviteToServer(
    serverId: string,
    newMember: string,
    serverKeys: Uint8Array[],
    options?: TxOptions & { note?: string },
  ): Promise<string> {
    const myAddress = await this.getAddress();
    if (!this.encryptionKeypair) throw new Error("Not initialized. Call init() first.");
    const serverPda = await deriveServerPda(serverId, this.programId);
    const inviterMemberPda = await deriveServerMemberPda(serverId, myAddress, this.programId);
    const newMemberPda = await deriveServerMemberPda(serverId, newMember, this.programId);

    // Look up new member's encryption key and wrap all server key versions for them
    const encKey = await lookupEncryptionKey(this.rpc, newMember, this.programId);
    if (!encKey) throw new Error(`Member ${newMember} not registered.`);
    const memberPubBytes = addressToBytes(encKey);
    const memberX = convertEd25519ToX25519(memberPubBytes, memberPubBytes).publicKey;
    const senderX = this.getX25519SecretKey();

    const keyWraps: Uint8Array[] = [];
    const keyNonces: Uint8Array[] = [];
    for (const key of serverKeys) {
      const nonce = nacl.randomBytes(24);
      const wrap = nacl.box(key, nonce, memberX, senderX);
      keyWraps.push(wrap);
      keyNonces.push(nonce);
    }

    const ix = buildInviteToServerInstruction({
      serverId, serverPda, inviter: myAddress,
      inviterMemberPda, newMember, newMemberPda,
      note: options?.note, keyWraps, keyNonces,
      payer: options?.payer, programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[1] = { ...ix.accounts[1], signer }; // payer
      }
      ix.accounts[2] = { ...ix.accounts[2], signer }; // inviter
    }
    return this.sendInstruction(ix, options?.payer);
  }

  async leaveServer(serverId: string, remainingMembers: string[], options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    if (!this.encryptionKeypair) throw new Error("Not initialized. Call init() first.");
    const serverPda = await deriveServerPda(serverId, this.programId);
    const memberPda = await deriveServerMemberPda(serverId, myAddress, this.programId);

    // Generate new server key and wrap for all remaining members
    const newServerKey = nacl.randomBytes(32);
    const senderX = this.getX25519SecretKey();
    const newKeyWraps: Uint8Array[] = [];
    const newKeyNonces: Uint8Array[] = [];
    const remainingMemberPdas: string[] = [];

    for (const member of remainingMembers) {
      const encKey = await lookupEncryptionKey(this.rpc, member, this.programId);
      if (!encKey) throw new Error(`Member ${member} not registered.`);
      const memberPubBytes = addressToBytes(encKey);
      const memberX = convertEd25519ToX25519(memberPubBytes, memberPubBytes).publicKey;
      const nonce = nacl.randomBytes(24);
      const wrap = nacl.box(newServerKey, nonce, memberX, senderX);
      newKeyWraps.push(wrap);
      newKeyNonces.push(nonce);
      remainingMemberPdas.push(await deriveServerMemberPda(serverId, member, this.programId));
    }

    const ix = buildLeaveServerInstruction({
      serverId, serverPda, member: myAddress, serverMemberPda: memberPda,
      remainingMemberPdas, newKeyWraps, newKeyNonces,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // member
    }
    return this.sendInstruction(ix, options?.payer);
  }

  // ========== Channels ==========

  async createChannel(params: {
    serverId?: string;
    channelType?: ChannelType;
    members: string[];
    payer?: string;
  }): Promise<{ channelId: string; channelPda: string; signature: string }> {
    const myAddress = await this.getAddress();
    if (!this.encryptionKeypair) throw new Error("Not initialized. Call init() first.");

    const channelType = params.channelType ?? ChannelType.Private;
    const members = params.members.includes(myAddress) ? params.members : [myAddress, ...params.members];

    if (channelType === ChannelType.Public && !params.serverId) {
      throw new Error("Public channels require a server.");
    }

    // Generate channel ID from a new keypair
    const channelKeypair = await generateKeyPair();
    const channelId = await getAddressFromPublicKey(channelKeypair.publicKey);
    const channelPda = await deriveChannelPda(channelId, 0, this.programId);

    let keyWraps: Uint8Array[] = [];
    let keyNonces: Uint8Array[] = [];
    let channelMemberPdas: string[] = [];
    let creatorServerMemberPda: string | undefined;

    // If server channel, derive creator's ServerMember PDA for auth
    if (params.serverId) {
      creatorServerMemberPda = await deriveServerMemberPda(params.serverId, myAddress, this.programId);
    }

    if (channelType === ChannelType.Private) {
      // Generate channel key and wrap for each member
      const channelKey = nacl.randomBytes(32);
      const senderX = this.getX25519SecretKey();

      for (const member of members) {
        const encKey = await lookupEncryptionKey(this.rpc, member, this.programId);
        if (!encKey) throw new Error(`Member ${member} not registered.`);
        const memberPubBytes = addressToBytes(encKey);
        const memberX = convertEd25519ToX25519(memberPubBytes, memberPubBytes).publicKey;
        const nonce = nacl.randomBytes(24);
        const wrap = nacl.box(channelKey, nonce, memberX, senderX);
        keyWraps.push(wrap);
        keyNonces.push(nonce);
      }

      channelMemberPdas = await Promise.all(
        members.map(m => deriveChannelMemberPda(channelId, m, this.programId))
      );
    }

    if (!this.configPda || !this.feeVault) throw new Error("Platform config not loaded. Call init() first.");
    const ix = buildCreateChannelInstruction({
      creator: myAddress, channelPda, channelId,
      serverId: params.serverId, channelType,
      members, keyWraps, keyNonces,
      creatorServerMemberPda, channelMemberPdas,
      configPda: this.configPda, feeVault: this.feeVault,
      payer: params.payer, programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!params.payer) {
        ix.accounts[1] = { ...ix.accounts[1], signer }; // payer
      }
      ix.accounts[2] = { ...ix.accounts[2], signer }; // creator
    }

    const signature = await this.sendInstruction(ix, params.payer);
    return { channelId, channelPda, signature };
  }

  /**
   * Start a private DM within a server. Creates a 2-person private channel.
   * If a channel already exists between you and this member, consider reusing it.
   */
  async startServerDM(serverId: string, memberWallet: string, options?: TxOptions): Promise<{ channelId: string; channelPda: string; signature: string }> {
    return this.createChannel({
      serverId,
      channelType: ChannelType.Private,
      members: [memberWallet],
      payer: options?.payer,
    });
  }

  async sendChannelMessage(params: {
    channelPda: string;
    message: string;
    channelKey: Uint8Array;
    keyVersion: number;
    senderServerMemberPda?: string; // required for public channels
    payer?: string;
  }): Promise<string> {
    if (!this.configPda || !this.feeVault) throw new Error("Platform config not loaded. Call init() first.");
    const myAddress = await this.getAddress();

    const messageBytes = new TextEncoder().encode(params.message);
    if (messageBytes.length > 900) throw new Error("Message too large (max 900 bytes).");

    const nonce = nacl.randomBytes(24);
    const ciphertext = nacl.secretbox(messageBytes, nonce, params.channelKey);

    const ix = buildSendChannelMessageInstruction({
      sender: myAddress, channelPda: params.channelPda,
      configPda: this.configPda, feeVault: this.feeVault,
      ciphertext, nonce, keyVersion: params.keyVersion,
      senderServerMemberPda: params.senderServerMemberPda,
      payer: params.payer, programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!params.payer) {
        ix.accounts[0] = { ...ix.accounts[0], signer }; // payer
      }
      ix.accounts[1] = { ...ix.accounts[1], signer }; // sender
    }
    return this.sendInstruction(ix, params.payer);
  }

  async addChannelMembers(channelPda: string, channelId: string, newMembers: string[], channelKeys: Uint8Array[], options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    if (!this.encryptionKeypair) throw new Error("Not initialized.");

    const senderX = this.getX25519SecretKey();
    const allKeyWraps: Uint8Array[][] = [];
    const allKeyNonces: Uint8Array[][] = [];

    for (const member of newMembers) {
      const encKey = await lookupEncryptionKey(this.rpc, member, this.programId);
      if (!encKey) throw new Error(`Member ${member} not registered.`);
      const memberPubBytes = addressToBytes(encKey);
      const memberX = convertEd25519ToX25519(memberPubBytes, memberPubBytes).publicKey;

      const memberWraps: Uint8Array[] = [];
      const memberNonces: Uint8Array[] = [];
      for (const key of channelKeys) {
        const nonce = nacl.randomBytes(24);
        const wrap = nacl.box(key, nonce, memberX, senderX);
        memberWraps.push(wrap);
        memberNonces.push(nonce);
      }
      allKeyWraps.push(memberWraps);
      allKeyNonces.push(memberNonces);
    }

    const channelMemberPdas = await Promise.all(
      newMembers.map(m => deriveChannelMemberPda(channelId, m, this.programId))
    );

    const ix = buildAddChannelMembersInstruction({
      creator: myAddress, channelPda,
      newMembers, keyWraps: allKeyWraps, keyNonces: allKeyNonces,
      channelMemberPdas, payer: options?.payer, programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[1] = { ...ix.accounts[1], signer }; // payer
      }
      ix.accounts[2] = { ...ix.accounts[2], signer }; // creator
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Remove a single member from a private channel. Rotates channel key.
   * To remove multiple members, call this once per member — each call bumps the channel version.
   */
  async removeChannelMember(
    channelId: string,
    currentVersion: number,
    removedMember: string,
    remainingMembers: string[],
    options?: TxOptions,
  ): Promise<{ newChannelPda: string; signature: string }> {
    const myAddress = await this.getAddress();
    if (!this.encryptionKeypair) throw new Error("Not initialized.");

    const oldChannelPda = await deriveChannelPda(channelId, currentVersion, this.programId);
    const newChannelPda = await deriveChannelPda(channelId, currentVersion + 1, this.programId);

    // Generate new channel key and wrap for remaining members
    const newChannelKey = nacl.randomBytes(32);
    const senderX = this.getX25519SecretKey();
    const newKeyWraps: Uint8Array[] = [];
    const newKeyNonces: Uint8Array[] = [];

    for (const member of remainingMembers) {
      const encKey = await lookupEncryptionKey(this.rpc, member, this.programId);
      if (!encKey) throw new Error(`Member ${member} not registered.`);
      const memberPubBytes = addressToBytes(encKey);
      const memberX = convertEd25519ToX25519(memberPubBytes, memberPubBytes).publicKey;
      const nonce = nacl.randomBytes(24);
      const wrap = nacl.box(newChannelKey, nonce, memberX, senderX);
      newKeyWraps.push(wrap);
      newKeyNonces.push(nonce);
    }

    const removedMemberPda = await deriveChannelMemberPda(channelId, removedMember, this.programId);
    const remainingMemberPdas = await Promise.all(
      remainingMembers.map(m => deriveChannelMemberPda(channelId, m, this.programId))
    );

    const ix = buildRemoveChannelMemberInstruction({
      creator: myAddress,
      oldChannelPda, newChannelPda,
      removedMember, removedMemberPda,
      newKeyWraps, newKeyNonces,
      remainingMemberPdas,
      payer: options?.payer, programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[3] = { ...ix.accounts[3], signer }; // payer (index shifted: old=2, new=3)
      }
      ix.accounts[4] = { ...ix.accounts[4], signer }; // creator (index shifted: old=3, new=4)
    }
    const signature = await this.sendInstruction(ix, options?.payer);
    return { newChannelPda, signature };
  }

  /**
   * Remove multiple members from a private channel (convenience wrapper).
   * Calls removeChannelMember once per member, chaining versions.
   */
  async removeChannelMembers(
    channelId: string,
    currentVersion: number,
    removeList: string[],
    allCurrentMembers: string[],
    options?: TxOptions,
  ): Promise<{ newChannelPda: string; signatures: string[] }> {
    let version = currentVersion;
    let members = [...allCurrentMembers];
    const signatures: string[] = [];
    let lastPda = "";

    for (const removedMember of removeList) {
      const remaining = members.filter(m => m !== removedMember);
      const result = await this.removeChannelMember(channelId, version, removedMember, remaining, options);
      signatures.push(result.signature);
      lastPda = result.newChannelPda;
      version++;
      members = remaining;
    }

    return { newChannelPda: lastPda, signatures };
  }

  async closeChannel(channelPda: string, channelId: string, members: string[], options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const channelMemberPdas = await Promise.all(
      members.map(m => deriveChannelMemberPda(channelId, m, this.programId))
    );
    const ix = buildCloseChannelInstruction({
      creator: myAddress, channelPda, channelMemberPdas,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // creator
    }
    return this.sendInstruction(ix, options?.payer);
  }

  // ========== Server Management ==========

  /**
   * Remove a member from a server. Admin/owner only. Rotates server key.
   * @param serverId - Server ID
   * @param removedMember - Wallet address of member to remove
   * @param remainingMembers - Wallet addresses of all members who stay
   */
  async removeServerMember(serverId: string, removedMember: string, remainingMembers: string[], options?: TxOptions & { note?: string }): Promise<string> {
    const myAddress = await this.getAddress();
    if (!this.encryptionKeypair) throw new Error("Not initialized. Call init() first.");
    const serverPda = await deriveServerPda(serverId, this.programId);
    const removedMemberPda = await deriveServerMemberPda(serverId, removedMember, this.programId);

    // Generate new server key and wrap for remaining members
    const newServerKey = nacl.randomBytes(32);
    const senderX = this.getX25519SecretKey();
    const newKeyWraps: Uint8Array[] = [];
    const newKeyNonces: Uint8Array[] = [];
    const remainingMemberPdas: string[] = [];

    for (const member of remainingMembers) {
      const encKey = await lookupEncryptionKey(this.rpc, member, this.programId);
      if (!encKey) throw new Error(`Member ${member} not registered.`);
      const memberPubBytes = addressToBytes(encKey);
      const memberX = convertEd25519ToX25519(memberPubBytes, memberPubBytes).publicKey;
      const nonce = nacl.randomBytes(24);
      const wrap = nacl.box(newServerKey, nonce, memberX, senderX);
      newKeyWraps.push(wrap);
      newKeyNonces.push(nonce);
      remainingMemberPdas.push(await deriveServerMemberPda(serverId, member, this.programId));
    }

    const ix = buildRemoveServerMemberInstruction({
      serverId, serverPda, admin: myAddress,
      removedMember, removedMemberPda, remainingMemberPdas,
      newKeyWraps, newKeyNonces, note: options?.note, programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // admin (also payer)
    }
    return this.sendInstruction(ix);
  }

  /**
   * Update server name. Owner only.
   */
  async updateServer(serverId: string, name: string, options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const serverPda = await deriveServerPda(serverId, this.programId);
    const nameBytes = new Uint8Array(32);
    nameBytes.set(new TextEncoder().encode(name.slice(0, 32)));

    const ix = buildUpdateServerInstruction({
      serverPda, owner: myAddress, name: nameBytes, programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // owner
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Close a server and all ServerMember accounts. Owner only. Reclaims all rent.
   * @param serverId - Server ID
   * @param members - All member wallet addresses (including yourself)
   */
  async closeServer(serverId: string, members: string[], options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const serverPda = await deriveServerPda(serverId, this.programId);
    const memberPdas = await Promise.all(
      members.map(m => deriveServerMemberPda(serverId, m, this.programId))
    );

    const ix = buildCloseServerInstruction({
      serverPda, owner: myAddress, memberPubkeys: members, memberPdas,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // owner
    }
    return this.sendInstruction(ix, options?.payer);
  }

  // ========== Key Rewrapping (crypto recovery) ==========

  /**
   * Rewrap server keys for a member whose encryption key changed.
   * You decrypt the keys locally, re-encrypt for the target's new encryption pubkey, submit.
   * @param serverId - Server ID
   * @param targetMember - Wallet of the member to help
   */
  async rewrapServerKeys(serverId: string, targetMember: string, options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    if (!this.encryptionKeypair) throw new Error("Not initialized.");

    const serverPda = await deriveServerPda(serverId, this.programId);
    const callerMemberPda = await deriveServerMemberPda(serverId, myAddress, this.programId);
    const targetMemberPda = await deriveServerMemberPda(serverId, targetMember, this.programId);

    // Read caller's wraps to decrypt server keys
    const callerMember = (await this.getServerMembers(serverId)).find(m => m.account.member === myAddress);
    if (!callerMember) throw new Error("You are not a server member.");

    // Read target's NEW encryption key
    const targetEncKey = await lookupEncryptionKey(this.rpc, targetMember, this.programId);
    if (!targetEncKey) throw new Error(`Target ${targetMember} not registered.`);

    // Read caller's own encryption key (the one used to wrap keys for us)
    const myEncKey = await lookupEncryptionKey(this.rpc, myAddress, this.programId);
    if (!myEncKey) throw new Error("Own encryption key not found.");

    const senderX = this.getX25519SecretKey();
    const myEncBytes = addressToBytes(myEncKey);
    const targetPubBytes = addressToBytes(targetEncKey);
    const targetX = convertEd25519ToX25519(targetPubBytes, targetPubBytes).publicKey;

    // Decrypt each key version, re-encrypt for target
    const newKeyWraps: Uint8Array[] = [];
    const newKeyNonces: Uint8Array[] = [];

    for (const kw of callerMember.account.keyWraps) {
      const key = this.unwrapKey(new Uint8Array(kw.wrappedKey), new Uint8Array(kw.nonce), myEncBytes);
      if (!key) throw new Error(`Failed to unwrap server key version ${kw.version}`);
      const nonce = nacl.randomBytes(24);
      const wrap = nacl.box(key, nonce, targetX, senderX);
      newKeyWraps.push(wrap);
      newKeyNonces.push(nonce);
    }

    const ix = buildRewrapServerKeysInstruction({
      serverPda, caller: myAddress,
      callerMemberPda, targetMember, targetMemberPda,
      newKeyWraps, newKeyNonces,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // caller
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Rewrap channel keys for a member whose encryption key changed.
   * @param channelId - Channel ID
   * @param channelVersion - Current channel version
   * @param targetMember - Wallet of the member to help
   */
  async rewrapChannelKeys(channelId: string, channelVersion: number, targetMember: string, options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    if (!this.encryptionKeypair) throw new Error("Not initialized.");

    const channelPda = await deriveChannelPda(channelId, channelVersion, this.programId);
    const callerMemberPda = await deriveChannelMemberPda(channelId, myAddress, this.programId);
    const targetMemberPda = await deriveChannelMemberPda(channelId, targetMember, this.programId);

    // Read caller's wraps
    const myChannels = await this.getMyChannels();
    const ch = myChannels.find(c => c.account.channelId === channelId);
    if (!ch) throw new Error("You are not a channel member.");

    // Read target's NEW encryption key
    const targetEncKey = await lookupEncryptionKey(this.rpc, targetMember, this.programId);
    if (!targetEncKey) throw new Error(`Target ${targetMember} not registered.`);

    const myEncKey = await lookupEncryptionKey(this.rpc, myAddress, this.programId);
    if (!myEncKey) throw new Error("Own encryption key not found.");

    const senderX = this.getX25519SecretKey();
    const myEncBytes = addressToBytes(myEncKey);
    const targetPubBytes = addressToBytes(targetEncKey);
    const targetX = convertEd25519ToX25519(targetPubBytes, targetPubBytes).publicKey;

    const newKeyWraps: Uint8Array[] = [];
    const newKeyNonces: Uint8Array[] = [];

    for (const kw of ch.account.keyWraps) {
      const key = this.unwrapKey(new Uint8Array(kw.wrappedKey), new Uint8Array(kw.nonce), myEncBytes);
      if (!key) throw new Error(`Failed to unwrap channel key version ${kw.version}`);
      const nonce = nacl.randomBytes(24);
      const wrap = nacl.box(key, nonce, targetX, senderX);
      newKeyWraps.push(wrap);
      newKeyNonces.push(nonce);
    }

    const ix = buildRewrapChannelKeysInstruction({
      channelPda, caller: myAddress,
      callerMemberPda, targetMember, targetMemberPda,
      newKeyWraps, newKeyNonces,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // caller
    }
    return this.sendInstruction(ix, options?.payer);
  }

  // ========== Profiles ==========

  /**
   * Create a profile. On-chain stores: username, principal, metadata_uri.
   * Display name, avatar, bio etc. go in the metadata JSON pointed to by metadataUri.
   */
  async setProfile(
    username: string,
    options?: TxOptions & {
      principal?: string;
      /** KeyPairSigner or 64-byte keypair for the principal wallet. Required when principal is set. */
      principalSigner?: KeyPairSigner | Uint8Array;
      metadataUri?: string;
    },
  ): Promise<string> {
    const myAddress = await this.getAddress();
    if (!this.configPda || !this.feeVault) throw new Error("Platform config not loaded. Call init() first.");

    if (options?.principal && !options?.principalSigner && !this.isExternalSigner()) {
      throw new Error("principalSigner is required when setting a principal. The principal wallet must co-sign the transaction.");
    }

    const profilePda = await deriveProfilePda(myAddress, this.programId);
    const usernameHash = await computeUsernameHash(username);
    const usernameLookupPda = await deriveUsernameLookupPda(usernameHash, this.programId);

    const ix = buildSetProfileInstruction({
      profilePda,
      owner: myAddress,
      username: encodeFixedString(username, 32),
      principal: options?.principal,
      metadataUri: options?.metadataUri ? new TextEncoder().encode(options.metadataUri) : undefined,
      configPda: this.configPda,
      feeVault: this.feeVault,
      usernameLookupPda,
      payer: options?.payer,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[1] = { ...ix.accounts[1], signer }; // payer
      }
      ix.accounts[2] = { ...ix.accounts[2], signer }; // owner
    }

    // Resolve principal signer
    const additionalSigners: KeyPairSigner[] = [];
    if (options?.principalSigner) {
      const ps = options.principalSigner instanceof Uint8Array
        ? await createKeyPairSignerFromBytes(options.principalSigner)
        : options.principalSigner;
      additionalSigners.push(ps);
    }
    return this.sendInstruction(ix, options?.payer, additionalSigners.length ? additionalSigners : undefined);
  }

  /**
   * Update metadata URI. Handles realloc automatically if URI length changes.
   * Does not change username or principal.
   */
  async updateProfile(metadataUri: string, options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const profilePda = await deriveProfilePda(myAddress, this.programId);

    const ix = buildUpdateProfileInstruction({
      profilePda,
      owner: myAddress,
      metadataUri: new TextEncoder().encode(metadataUri),
      payer: options?.payer,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[1] = { ...ix.accounts[1], signer }; // payer
      }
      ix.accounts[2] = { ...ix.accounts[2], signer }; // owner
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Update the principal (human owner) of a profile.
   * Requires the new principal to co-sign. Pass undefined to remove principal.
   */
  async updatePrincipal(
    newPrincipal?: string,
    options?: TxOptions & {
      /** KeyPairSigner or 64-byte keypair for the NEW principal wallet. Required when newPrincipal is set. */
      principalSigner?: KeyPairSigner | Uint8Array;
    },
  ): Promise<string> {
    const myAddress = await this.getAddress();
    const profilePda = await deriveProfilePda(myAddress, this.programId);

    if (newPrincipal && !options?.principalSigner && !this.isExternalSigner()) {
      throw new Error("principalSigner is required when setting a new principal. The new principal wallet must co-sign the transaction.");
    }

    const ix = buildUpdatePrincipalInstruction({
      profilePda,
      owner: myAddress,
      newPrincipal,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // owner
    }

    const additionalSigners: KeyPairSigner[] = [];
    if (options?.principalSigner) {
      const ps = options.principalSigner instanceof Uint8Array
        ? await createKeyPairSignerFromBytes(options.principalSigner)
        : options.principalSigner;
      additionalSigners.push(ps);
    }
    return this.sendInstruction(ix, options?.payer, additionalSigners.length ? additionalSigners : undefined);
  }

  /**
   * Fetch and deserialize a profile for a given wallet (defaults to self).
   */
  async getProfile(wallet?: string): Promise<ProfileAccount | null> {
    const addr = wallet ?? await this.getAddress();
    const pda = await deriveProfilePda(addr, this.programId);
    try {
      const acc = await this.rpc.getAccountInfo(address(pda), { encoding: "base64" }).send();
      if (!acc.value) return null;
      const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
      return deserializeProfile(new Uint8Array(data));
    } catch { return null; }
  }

  /**
   * Look up a profile by username. Computes the hash, derives PDA, fetches the profile.
   */
  async lookupUsername(username: string): Promise<ProfileAccount | null> {
    const usernameHash = await computeUsernameHash(username);
    const lookupPda = await deriveUsernameLookupPda(usernameHash, this.programId);
    try {
      // The UsernameLookup PDA points to the profile owner
      // Fetch the lookup account, extract owner pubkey, then fetch profile
      const acc = await this.rpc.getAccountInfo(address(lookupPda), { encoding: "base64" }).send();
      if (!acc.value) return null;
      const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
      // UsernameLookup layout: disc(8) + username_hash(32) + owner(32)
      const { getBase58Decoder } = await import("@solana/kit");
      const owner = getBase58Decoder().decode(new Uint8Array(data).subarray(40, 72));
      return this.getProfile(owner);
    } catch { return null; }
  }

  /**
   * Update your username. Deletes old profile + lookup, then recreates with new username.
   * Display name and avatar are preserved. Username must be unique.
   * Returns the setProfile transaction signature.
   */
  /**
   * Delete your profile and username. Rent returned to wallet.
   * This frees your username for others to claim.
   */
  async deleteProfile(options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const profilePda = await deriveProfilePda(myAddress, this.programId);

    const profile = await this.getProfile();
    if (!profile) throw new Error("No profile found.");

    const usernameHash = await computeUsernameHash(profile.username);
    const lookupPda = await deriveUsernameLookupPda(usernameHash, this.programId);

    const ix = buildDeleteProfileInstruction({
      profilePda,
      owner: myAddress,
      usernameLookupPda: lookupPda,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[1] = { ...ix.accounts[1], signer }; // owner
    }
    return this.sendInstruction(ix, options?.payer);
  }

  // ========== Channel Metadata ==========

  /**
   * Set metadata for a channel (name, description, icon).
   */
  async setChannelMeta(
    channelId: string,
    name: string,
    description: string = "",
    iconUri: string = "",
    options?: TxOptions,
  ): Promise<string> {
    const myAddress = await this.getAddress();
    if (!this.configPda || !this.feeVault) throw new Error("Platform config not loaded. Call init() first.");

    const channelPda = await deriveChannelPda(channelId, 0, this.programId);
    const channelMetaPda = await deriveChannelMetaPda(channelId, this.programId);

    const ix = buildSetChannelMetaInstruction({
      channelMetaPda,
      channelPda,
      authority: myAddress,
      name: encodeFixedString(name, 32),
      description: encodeFixedString(description, 128),
      iconUri: encodeFixedString(iconUri, 128),
      configPda: this.configPda,
      feeVault: this.feeVault,
      payer: options?.payer,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[2] = { ...ix.accounts[2], signer }; // payer
      }
      ix.accounts[3] = { ...ix.accounts[3], signer }; // authority
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Update metadata for a channel.
   */
  async updateChannelMeta(
    channelId: string,
    name: string,
    description: string = "",
    iconUri: string = "",
    options?: TxOptions,
  ): Promise<string> {
    const myAddress = await this.getAddress();
    const channelPda = await deriveChannelPda(channelId, 0, this.programId);
    const channelMetaPda = await deriveChannelMetaPda(channelId, this.programId);

    const ix = buildUpdateChannelMetaInstruction({
      channelMetaPda,
      channelPda,
      authority: myAddress,
      name: encodeFixedString(name, 32),
      description: encodeFixedString(description, 128),
      iconUri: encodeFixedString(iconUri, 128),
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[2] = { ...ix.accounts[2], signer }; // authority
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Fetch channel metadata.
   */
  async getChannelMeta(channelId: string): Promise<ChannelMetaAccount | null> {
    const pda = await deriveChannelMetaPda(channelId, this.programId);
    try {
      const acc = await this.rpc.getAccountInfo(address(pda), { encoding: "base64" }).send();
      if (!acc.value) return null;
      const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
      return deserializeChannelMeta(new Uint8Array(data));
    } catch { return null; }
  }

  // ========== Server Metadata ==========

  /**
   * Set metadata for a server (description, icon, website).
   */
  async setServerMeta(
    serverId: string,
    description: string = "",
    iconUri: string = "",
    website: string = "",
    options?: TxOptions,
  ): Promise<string> {
    const myAddress = await this.getAddress();
    if (!this.configPda || !this.feeVault) throw new Error("Platform config not loaded. Call init() first.");

    const serverPda = await deriveServerPda(serverId, this.programId);
    const serverMetaPda = await deriveServerMetaPda(serverId, this.programId);

    // Check if authority is server owner; if not, include admin PDA
    let adminPda: string | undefined;
    const server = await this.getServer(serverId);
    if (server && server.owner !== myAddress) {
      adminPda = await deriveServerAdminPda(serverId, myAddress, this.programId);
    }

    const ix = buildSetServerMetaInstruction({
      serverMetaPda,
      serverPda,
      authority: myAddress,
      description: encodeFixedString(description, 128),
      iconUri: encodeFixedString(iconUri, 128),
      website: encodeFixedString(website, 128),
      configPda: this.configPda,
      feeVault: this.feeVault,
      adminPda,
      payer: options?.payer,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[2] = { ...ix.accounts[2], signer }; // payer
      }
      ix.accounts[3] = { ...ix.accounts[3], signer }; // authority
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Update metadata for a server.
   */
  async updateServerMeta(
    serverId: string,
    description: string = "",
    iconUri: string = "",
    website: string = "",
    options?: TxOptions,
  ): Promise<string> {
    const myAddress = await this.getAddress();
    const serverPda = await deriveServerPda(serverId, this.programId);
    const serverMetaPda = await deriveServerMetaPda(serverId, this.programId);

    let adminPda: string | undefined;
    const server = await this.getServer(serverId);
    if (server && server.owner !== myAddress) {
      adminPda = await deriveServerAdminPda(serverId, myAddress, this.programId);
    }

    const ix = buildUpdateServerMetaInstruction({
      serverMetaPda,
      serverPda,
      authority: myAddress,
      description: encodeFixedString(description, 128),
      iconUri: encodeFixedString(iconUri, 128),
      website: encodeFixedString(website, 128),
      adminPda,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[2] = { ...ix.accounts[2], signer }; // authority
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Fetch server metadata.
   */
  async getServerMeta(serverId: string): Promise<ServerMetaAccount | null> {
    const pda = await deriveServerMetaPda(serverId, this.programId);
    try {
      const acc = await this.rpc.getAccountInfo(address(pda), { encoding: "base64" }).send();
      if (!acc.value) return null;
      const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
      return deserializeServerMeta(new Uint8Array(data));
    } catch { return null; }
  }

  // ========== Admin Permissions ==========

  /**
   * Grant permissions to a member, creating their ServerAdmin record.
   */
  async grantPermissions(
    serverId: string,
    member: string,
    permissions: number,
    options?: TxOptions,
  ): Promise<string> {
    const myAddress = await this.getAddress();
    const serverPda = await deriveServerPda(serverId, this.programId);
    const adminRecordPda = await deriveServerAdminPda(serverId, member, this.programId);

    // Check if authority is server owner; if not, include their admin PDA
    let authorityAdminPda: string | undefined;
    const server = await this.getServer(serverId);
    if (server && server.owner !== myAddress) {
      authorityAdminPda = await deriveServerAdminPda(serverId, myAddress, this.programId);
    }

    const ix = buildGrantPermissionsInstruction({
      adminRecordPda,
      serverPda,
      serverId,
      member,
      permissions,
      authority: myAddress,
      authorityAdminPda,
      payer: options?.payer,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[2] = { ...ix.accounts[2], signer }; // payer
      }
      ix.accounts[3] = { ...ix.accounts[3], signer }; // authority
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Revoke all permissions from a member, closing their ServerAdmin record.
   */
  async revokePermissions(serverId: string, member: string, options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const serverPda = await deriveServerPda(serverId, this.programId);
    const adminRecordPda = await deriveServerAdminPda(serverId, member, this.programId);

    let authorityAdminPda: string | undefined;
    const server = await this.getServer(serverId);
    if (server && server.owner !== myAddress) {
      authorityAdminPda = await deriveServerAdminPda(serverId, myAddress, this.programId);
    }

    const ix = buildRevokePermissionsInstruction({
      adminRecordPda,
      serverPda,
      serverId,
      member,
      authority: myAddress,
      authorityAdminPda,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      ix.accounts[2] = { ...ix.accounts[2], signer }; // authority
    }
    return this.sendInstruction(ix, options?.payer);
  }

  /**
   * Fetch a member's admin record for a server.
   */
  async getServerAdmin(serverId: string, member: string): Promise<ServerAdminAccount | null> {
    const pda = await deriveServerAdminPda(serverId, member, this.programId);
    try {
      const acc = await this.rpc.getAccountInfo(address(pda), { encoding: "base64" }).send();
      if (!acc.value) return null;
      const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
      return deserializeServerAdmin(new Uint8Array(data));
    } catch { return null; }
  }

  /**
   * Get all admin records for a server.
   */
  async getServerAdmins(serverId: string): Promise<{ pda: string; account: ServerAdminAccount }[]> {
    const programAddr = address(this.programId);
    const disc = bytesToBase58(ACCOUNT_DISCRIMINATORS.ServerAdmin);
    const serverIdB58 = bytesToBase58(addressToBytes(serverId));

    const accounts = await this.rpc.getProgramAccounts(programAddr, {
      encoding: "base64",
      filters: [
        { memcmp: { offset: 0n, bytes: disc as any, encoding: "base58" } },
        { memcmp: { offset: 8n, bytes: serverIdB58 as any, encoding: "base58" } },
      ],
    }).send();

    return accounts.map(acc => {
      const data = Buffer.from(acc.account.data[0] as unknown as string, "base64");
      return { pda: acc.pubkey as unknown as string, account: deserializeServerAdmin(new Uint8Array(data)) };
    });
  }

  // ========== Bans ==========

  // ========== Config Upgrade ==========

  /**
   * Upgrade the platform config account (one-time migration to add new fee fields).
   */
  async upgradeConfig(options?: TxOptions): Promise<string> {
    const myAddress = await this.getAddress();
    const configPda = await deriveConfigPda(this.programId);

    const ix = buildUpgradeConfigInstruction({
      configPda,
      authority: myAddress,
      payer: options?.payer,
      programId: this.programId,
    });
    if (this.signerPromise) {
      const signer = await this.signerPromise;
      if (!options?.payer) {
        ix.accounts[1] = { ...ix.accounts[1], signer }; // payer
      }
      ix.accounts[2] = { ...ix.accounts[2], signer }; // authority
    }
    return this.sendInstruction(ix, options?.payer);
  }

  // ========== Discovery ==========

  /**
   * Find all servers you're a member of.
   * Returns ServerMember accounts with server details.
   */
  async getMyServers(): Promise<{ pda: string; account: ServerMemberAccount; server: ServerAccount }[]> {
    const myAddress = await this.getAddress();
    const programAddr = address(this.programId);
    const disc = bytesToBase58(ACCOUNT_DISCRIMINATORS.ServerMember);

    const accounts = await this.rpc.getProgramAccounts(programAddr, {
      encoding: "base64",
      filters: [
        { memcmp: { offset: 0n, bytes: disc as any, encoding: "base58" } },
        { memcmp: { offset: 40n, bytes: myAddress as any, encoding: "base58" } },
      ],
    }).send();

    const results: { pda: string; account: ServerMemberAccount; server: ServerAccount }[] = [];
    for (const acc of accounts) {
      const data = Buffer.from(acc.account.data[0] as unknown as string, "base64");
      const memberAccount = deserializeServerMember(new Uint8Array(data));
      const serverPda = await deriveServerPda(memberAccount.serverId, this.programId);
      try {
        const serverData = await this.rpc.getAccountInfo(address(serverPda), { encoding: "base64" }).send();
        if (serverData.value) {
          const serverBytes = Buffer.from(serverData.value.data[0] as unknown as string, "base64");
          const server = deserializeServer(new Uint8Array(serverBytes));
          results.push({ pda: acc.pubkey as unknown as string, account: memberAccount, server });
        }
      } catch {}
    }
    return results;
  }

  /**
   * Find all private channels you're a member of.
   * Returns ChannelMember accounts with channel details.
   */
  async getMyChannels(): Promise<{ pda: string; account: ChannelMemberAccount; channel: ChannelAccount | null }[]> {
    const myAddress = await this.getAddress();
    const programAddr = address(this.programId);
    const disc = bytesToBase58(ACCOUNT_DISCRIMINATORS.ChannelMember);

    const accounts = await this.rpc.getProgramAccounts(programAddr, {
      encoding: "base64",
      filters: [
        { memcmp: { offset: 0n, bytes: disc as any, encoding: "base58" } },
        { memcmp: { offset: 40n, bytes: myAddress as any, encoding: "base58" } },
      ],
    }).send();

    const results: { pda: string; account: ChannelMemberAccount; channel: ChannelAccount | null }[] = [];
    for (const acc of accounts) {
      const data = Buffer.from(acc.account.data[0] as unknown as string, "base64");
      const memberAccount = deserializeChannelMember(new Uint8Array(data));
      // Find current channel version from highest key_wraps version
      const maxVersion = memberAccount.keyWraps.reduce((max, kw) => Math.max(max, kw.version), 0);
      const channelPda = await deriveChannelPda(memberAccount.channelId, maxVersion, this.programId);
      let channel: ChannelAccount | null = null;
      try {
        const channelData = await this.rpc.getAccountInfo(address(channelPda), { encoding: "base64" }).send();
        if (channelData.value) {
          const channelBytes = Buffer.from(channelData.value.data[0] as unknown as string, "base64");
          channel = deserializeChannel(new Uint8Array(channelBytes));
        }
      } catch {}
      results.push({ pda: acc.pubkey as unknown as string, account: memberAccount, channel });
    }
    return results;
  }

  /**
   * Get all members of a server.
   */
  async getServerMembers(serverId: string): Promise<{ pda: string; account: ServerMemberAccount }[]> {
    const programAddr = address(this.programId);
    const disc = bytesToBase58(ACCOUNT_DISCRIMINATORS.ServerMember);
    const serverIdBytes = addressToBytes(serverId);
    const serverIdB58 = bytesToBase58(serverIdBytes);

    const accounts = await this.rpc.getProgramAccounts(programAddr, {
      encoding: "base64",
      filters: [
        { memcmp: { offset: 0n, bytes: disc as any, encoding: "base58" } },
        { memcmp: { offset: 8n, bytes: serverIdB58 as any, encoding: "base58" } },
      ],
    }).send();

    return accounts.map(acc => {
      const data = Buffer.from(acc.account.data[0] as unknown as string, "base64");
      return { pda: acc.pubkey as unknown as string, account: deserializeServerMember(new Uint8Array(data)) };
    });
  }

  /**
   * Get all channels in a server (public + private you have access to).
   */
  async getServerChannels(serverId: string): Promise<{ pda: string; account: ChannelAccount }[]> {
    const programAddr = address(this.programId);
    const disc = bytesToBase58(ACCOUNT_DISCRIMINATORS.Channel);
    // Channel layout: disc(8) + channel_id(32) + Option<Pubkey> server_id
    // For Some(server_id): byte at offset 40 = 1, then server_id at offset 41
    // Filter: disc match + byte 40 = 0x01 + server_id at 41
    const serverIdBytes = addressToBytes(serverId);

    // Build filter: 1 byte (Some tag) + 32 bytes (server_id)
    const filterBytes = new Uint8Array(33);
    filterBytes[0] = 1; // Some
    filterBytes.set(serverIdBytes, 1);
    const filterB58 = bytesToBase58(filterBytes);

    const accounts = await this.rpc.getProgramAccounts(programAddr, {
      encoding: "base64",
      filters: [
        { memcmp: { offset: 0n, bytes: disc as any, encoding: "base58" } },
        { memcmp: { offset: 40n, bytes: filterB58 as any, encoding: "base58" } },
      ],
    }).send();

    return accounts.map(acc => {
      const data = Buffer.from(acc.account.data[0] as unknown as string, "base64");
      return { pda: acc.pubkey as unknown as string, account: deserializeChannel(new Uint8Array(data)) };
    });
  }

  /**
   * Get a single server's info.
   */
  async getServer(serverId: string): Promise<ServerAccount | null> {
    const serverPda = await deriveServerPda(serverId, this.programId);
    try {
      const acc = await this.rpc.getAccountInfo(address(serverPda), { encoding: "base64" }).send();
      if (!acc.value) return null;
      const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
      return deserializeServer(new Uint8Array(data));
    } catch { return null; }
  }

  /**
   * Get your ServerMember record for a specific server (includes key wraps).
   */
  async getServerMember(serverId: string, member?: string): Promise<ServerMemberAccount | null> {
    const memberAddr = member ?? await this.getAddress();
    const pda = await deriveServerMemberPda(serverId, memberAddr, this.programId);
    try {
      const acc = await this.rpc.getAccountInfo(address(pda), { encoding: "base64" }).send();
      if (!acc.value) return null;
      const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
      return deserializeServerMember(new Uint8Array(data));
    } catch { return null; }
  }

  /**
   * Get a channel's info.
   */
  async getChannel(channelId: string, version: number = 0): Promise<ChannelAccount | null> {
    const channelPda = await deriveChannelPda(channelId, version, this.programId);
    try {
      const acc = await this.rpc.getAccountInfo(address(channelPda), { encoding: "base64" }).send();
      if (!acc.value) return null;
      const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
      return deserializeChannel(new Uint8Array(data));
    } catch { return null; }
  }

  /**
   * Get your ChannelMember record for a specific channel (includes key wraps).
   */
  async getChannelMember(channelId: string, member?: string): Promise<ChannelMemberAccount | null> {
    const memberAddr = member ?? await this.getAddress();
    const pda = await deriveChannelMemberPda(channelId, memberAddr, this.programId);
    try {
      const acc = await this.rpc.getAccountInfo(address(pda), { encoding: "base64" }).send();
      if (!acc.value) return null;
      const data = Buffer.from(acc.value.data[0] as unknown as string, "base64");
      return deserializeChannelMember(new Uint8Array(data));
    } catch { return null; }
  }

  // ========== Key Management ==========

  /**
   * Unwrap a key from a KeyWrap using your encryption keypair.
   * Works for both server keys (from ServerMember) and channel keys (from ChannelMember).
   * @param wrappedKey - The encrypted symmetric key
   * @param nonce - 24-byte nonce used during wrapping
   * @param wrapperEncryptionPubkey - Encryption public key of whoever wrapped the key (admin/creator)
   * @returns The unwrapped symmetric key, or null if decryption fails
   */
  unwrapKey(wrappedKey: Uint8Array, nonce: Uint8Array, wrapperEncryptionPubkey: Uint8Array): Uint8Array | null {
    if (!this.encryptionKeypair) throw new Error("Not initialized. Call init() first.");
    const myX = this.getX25519SecretKey();
    const theirX = convertEd25519ToX25519(wrapperEncryptionPubkey, wrapperEncryptionPubkey).publicKey;
    return nacl.box.open(wrappedKey, nonce, theirX, myX);
  }

  // ========== Channel Messages ==========

  /**
   * Read messages from a channel.
   * @param channelId - Channel ID
   * @param channelKey - Decrypted symmetric key for this channel/server
   * @param options - limit, since (unix timestamp)
   */
  async readChannelMessages(
    channelId: string,
    channelKey: Uint8Array,
    options?: { limit?: number; since?: number },
  ): Promise<ChannelMessage[]> {
    const limit = options?.limit ?? 100;
    const since = options?.since ?? 0;

    // Find the channel PDA to scan signatures against
    // Try version 0 first, then scan up
    let channelPda: string | null = null;
    for (let v = 0; v < 100; v++) {
      const pda = await deriveChannelPda(channelId, v, this.programId);
      try {
        const acc = await this.rpc.getAccountInfo(address(pda), { encoding: "base64" }).send();
        if (acc.value) { channelPda = pda; break; }
      } catch {}
      if (v > 0) break; // If v0 doesn't exist, channel doesn't exist
    }
    if (!channelPda) return [];

    // Scan signatures for the channel PDA
    let allSignatures: Array<{ signature: string; blockTime?: number | null }> = [];
    let before: string | undefined;
    while (allSignatures.length < limit * 5) {
      const result = await this.rpc.getSignaturesForAddress(address(channelPda) as any, {
        before: before as any, limit: 1000,
      }).send();
      if (result.length === 0) break;
      for (const s of result) {
        allSignatures.push({ signature: s.signature, blockTime: s.blockTime != null ? Number(s.blockTime) : null });
      }
      before = result[result.length - 1].signature;
      if (result.length < 1000) break;
    }

    if (since > 0) allSignatures = allSignatures.filter(s => s.blockTime && s.blockTime > since);

    const messages: ChannelMessage[] = [];
    for (const sig of allSignatures) {
      const tx = await this.rpc.getTransaction(sig.signature as any, {
        encoding: "json" as const, maxSupportedTransactionVersion: 0,
      }).send();
      if (!tx?.meta?.logMessages) continue;
      const events = parseChannelMessageSentEvents(tx.meta.logMessages as string[]);
      for (const event of events) {
        if (event.channelId !== channelId) continue;
        try {
          const plaintext = nacl.secretbox.open(event.ciphertext, event.nonce, channelKey);
          if (plaintext) {
            messages.push({
              sender: event.sender,
              channelId: event.channelId,
              version: event.version,
              keyVersion: event.keyVersion,
              text: new TextDecoder().decode(plaintext),
              timestamp: event.timestamp,
              txSignature: sig.signature,
            });
          }
        } catch {}
      }
      if (messages.length >= limit) break;
    }
    return messages.sort((a, b) => a.timestamp - b.timestamp).slice(0, limit);
  }

  /**
   * Listen for new channel messages in real-time via WebSocket.
   * @param channelPda - Channel PDA to listen on
   * @param channelKey - Decrypted symmetric key
   * @param callback - Called for each new decrypted message
   * @returns Unsubscribe function
   */
  async listenChannel(
    channelPda: string,
    channelKey: Uint8Array,
    callback: (msg: ChannelMessage) => void,
  ): Promise<() => void> {
    const subscriptions = this.getSubscriptions();
    let aborted = false;
    const abortController = new AbortController();

    const processLogs = async () => {
      const subscription = await subscriptions
        .logsNotifications({ mentions: [address(channelPda)] }, { commitment: "confirmed" })
        .subscribe({ abortSignal: abortController.signal });
      for await (const notification of subscription) {
        if (aborted) break;
        const logInfo = notification.value;
        if (logInfo.err) continue;
        const events = parseChannelMessageSentEvents(logInfo.logs as string[]);
        for (const event of events) {
          try {
            const plaintext = nacl.secretbox.open(event.ciphertext, event.nonce, channelKey);
            if (plaintext) {
              callback({
                sender: event.sender,
                channelId: event.channelId,
                version: event.version,
                keyVersion: event.keyVersion,
                text: new TextDecoder().decode(plaintext),
                timestamp: event.timestamp,
                txSignature: notification.value.signature,
              });
            }
          } catch {}
        }
      }
    };

    processLogs().catch(() => {});
    return () => { aborted = true; abortController.abort(); };
  }

  /**
   * Listen for messages across all channels in a server via WebSocket.
   * Subscribes to each channel PDA individually (typically 10-50 per server).
   * 
   * Much more efficient than program-wide listening — you only receive events
   * for YOUR server's channels, not every message on the protocol globally.
   *
   * @param serverId - Server ID to listen to
   * @param keys - Map of keyVersion → decrypted symmetric key (server key versions)
   * @param callback - Called for each new decrypted message
   * @returns Unsubscribe function that stops all channel subscriptions
   */
  async listenServer(
    serverId: string,
    keys: Map<number, Uint8Array>,
    callback: (msg: ChannelMessage) => void,
  ): Promise<() => void> {
    // Discover all channels in the server
    const channels = await this.getServerChannels(serverId);
    const unsubscribers: (() => void)[] = [];

    for (const { pda, account: channel } of channels) {
      // For public channels, use server key. For private, caller handles separately.
      if (channel.channelType === 1) { // Public
        const unsub = await this.listenChannelMultiKey(pda, keys, callback);
        unsubscribers.push(unsub);
      }
    }

    return () => { unsubscribers.forEach(fn => fn()); };
  }

  /**
   * Listen for channel messages with multiple key versions.
   * Tries each key version until decryption succeeds.
   */
  private async listenChannelMultiKey(
    channelPda: string,
    keys: Map<number, Uint8Array>,
    callback: (msg: ChannelMessage) => void,
  ): Promise<() => void> {
    const subscriptions = this.getSubscriptions();
    let aborted = false;
    const abortController = new AbortController();

    const processLogs = async () => {
      const subscription = await subscriptions
        .logsNotifications({ mentions: [address(channelPda)] }, { commitment: "confirmed" })
        .subscribe({ abortSignal: abortController.signal });
      for await (const notification of subscription) {
        if (aborted) break;
        const logInfo = notification.value;
        if (logInfo.err) continue;
        const events = parseChannelMessageSentEvents(logInfo.logs as string[]);
        for (const event of events) {
          // Try the specified key_version first, then fall back to trying all keys
          const keyVersionsToTry = [event.keyVersion, ...Array.from(keys.keys()).filter(v => v !== event.keyVersion)];
          for (const v of keyVersionsToTry) {
            const key = keys.get(v);
            if (!key) continue;
            try {
              const plaintext = nacl.secretbox.open(event.ciphertext, event.nonce, key);
              if (plaintext) {
                callback({
                  sender: event.sender,
                  channelId: event.channelId,
                  version: event.version,
                  keyVersion: event.keyVersion,
                  text: new TextDecoder().decode(plaintext),
                  timestamp: event.timestamp,
                  txSignature: notification.value.signature,
                });
                break;
              }
            } catch {}
          }
        }
      }
    };

    processLogs().catch(() => {});
    return () => { aborted = true; abortController.abort(); };
  }

  // ========== Helpers ==========

  private getX25519SecretKey(): Uint8Array {
    if (!this.encryptionKeypair) throw new Error("Not initialized.");
    return convertEd25519ToX25519(
      this.encryptionKeypair.publicKey, this.encryptionKeypair.secretKey,
    ).secretKey;
  }

  private getX25519PublicKey(): Uint8Array {
    if (!this.encryptionKeypair) throw new Error("Not initialized.");
    return convertEd25519ToX25519(
      this.encryptionKeypair.publicKey, this.encryptionKeypair.secretKey,
    ).publicKey;
  }

  private async sendInstruction(instruction: any, payerOverride?: string, additionalSigners?: KeyPairSigner[]): Promise<string> {
    const myAddress = await this.getAddress();
    const feePayer = payerOverride ?? myAddress;
    const { value: latestBlockhash } = await this.rpc.getLatestBlockhash().send();

    if (this.isExternalSigner()) {
      const txMessage = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(address(feePayer), m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
        (m) => appendTransactionMessageInstruction(instruction, m),
      );
      const { compileTransaction, getTransactionEncoder, getTransactionDecoder } = await import("@solana/kit");
      const compiledTx = compileTransaction(txMessage);
      const unsignedBytes = new Uint8Array(getTransactionEncoder().encode(compiledTx));
      const signedBytes = await this.externalSigner!(unsignedBytes, latestBlockhash.blockhash, myAddress);
      const signedTx = getTransactionDecoder().decode(signedBytes);
      const sig = getSignatureFromTransaction(signedTx);
      const b64 = Buffer.from(signedBytes).toString("base64");
      await this.rpc.sendTransaction(b64 as any, { encoding: "base64" as any }).send();
      for (let i = 0; i < 30; i++) {
        const statuses = await this.rpc.getSignatureStatuses([sig as any]).send();
        const status = statuses.value[0]?.confirmationStatus;
        if (status === "confirmed" || status === "finalized") return sig;
        await new Promise(r => setTimeout(r, 1000));
      }
      throw new Error(`Transaction ${sig} not confirmed after 30s`);
    } else {
      const signer = await this.signerPromise!;
      const sendAndConfirm = sendAndConfirmTransactionFactory({
        rpc: this.rpc as any,
        rpcSubscriptions: this.getSubscriptions() as any,
      });
      // Attach additional signers to their instruction accounts
      if (additionalSigners?.length) {
        for (const addSigner of additionalSigners) {
          for (let i = 0; i < instruction.accounts.length; i++) {
            const acct = instruction.accounts[i];
            if (acct.address === addSigner.address && !acct.signer) {
              instruction.accounts[i] = { ...acct, signer: addSigner };
            }
          }
        }
      }
      const txMessage = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(payerOverride ? address(feePayer) : signer.address, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
        (m) => appendTransactionMessageInstruction(instruction, m),
      );
      const signedTx = await signTransactionMessageWithSigners(txMessage);
      const sig = getSignatureFromTransaction(signedTx);
      await sendAndConfirm(signedTx as any, { commitment: "confirmed" });
      return sig;
    }
  }

  private getSubscriptions(): ReturnType<typeof createSolanaRpcSubscriptions> {
    if (!this.rpcSubscriptions) {
      const wsUrl = this.rpcUrl.replace("https://", "wss://").replace("http://", "ws://");
      this.rpcSubscriptions = createSolanaRpcSubscriptions(wsUrl as any);
    }
    return this.rpcSubscriptions;
  }

  private senderEncKeyCache = new Map<string, Uint8Array | null>();

  private async resolveSenderEncKey(sender: string): Promise<Uint8Array | null> {
    if (this.senderEncKeyCache.has(sender)) return this.senderEncKeyCache.get(sender)!;
    const encAddr = await lookupEncryptionKey(this.rpc, sender, this.programId);
    const result = encAddr ? addressToBytes(encAddr) : null;
    this.senderEncKeyCache.set(sender, result);
    return result;
  }

  private async decryptToBytes(event: MessageSentEvent): Promise<Uint8Array | null> {
    const senderEncKey = await this.resolveSenderEncKey(event.sender);
    if (!senderEncKey) return null;
    if (this.encryptionKeypair) {
      const result = decryptRaw(event.ciphertext, event.nonce, senderEncKey, this.encryptionKeypair.secretKey);
      if (result) return result;
    }
    if (this.keypairBytes) {
      return decryptRaw(event.ciphertext, event.nonce, senderEncKey, this.keypairBytes);
    }
    return null;
  }

  private async reassembleMessages(events: MessageSentEvent[]): Promise<Message[]> {
    const chunkGroups = new Map<string, { decoded: ReturnType<typeof decodeMessage>; event: MessageSentEvent }[]>();
    const standaloneMessages: Message[] = [];

    for (const event of events) {
      const raw = await this.decryptToBytes(event);
      if (!raw) continue;
      try {
        const decoded = decodeMessage(raw);
        const msgIdHex = hexEncode(decoded.messageId);
        if (decoded.totalChunks === 1) {
          standaloneMessages.push({
            sender: event.sender, recipient: event.recipient,
            text: new TextDecoder().decode(decoded.payload),
            timestamp: event.timestamp, messageId: decoded.messageId,
            txSignatures: [event.txSignature || ""],
          });
        } else {
          if (!chunkGroups.has(msgIdHex)) chunkGroups.set(msgIdHex, []);
          chunkGroups.get(msgIdHex)!.push({ decoded, event });
        }
      } catch {}
    }

    for (const [, chunks] of chunkGroups) {
      chunks.sort((a, b) => a.decoded.chunkIndex - b.decoded.chunkIndex);
      if (chunks.length !== chunks[0].decoded.totalChunks) continue;
      const combined = new Uint8Array(chunks.reduce((s, c) => s + c.decoded.payload.length, 0));
      let offset = 0;
      for (const c of chunks) { combined.set(c.decoded.payload, offset); offset += c.decoded.payload.length; }
      standaloneMessages.push({
        sender: chunks[0].event.sender, recipient: chunks[0].event.recipient,
        text: new TextDecoder().decode(combined),
        timestamp: chunks[0].event.timestamp, messageId: chunks[0].decoded.messageId,
        txSignatures: chunks.map(c => c.event.txSignature || ""),
      });
    }
    return standaloneMessages.sort((a, b) => a.timestamp - b.timestamp);
  }

  private async assembleChunks(events: MessageSentEvent[]): Promise<Message | null> {
    const decoded = (await Promise.all(events.map(async e => {
      const raw = await this.decryptToBytes(e);
      if (!raw) return null;
      return { decoded: decodeMessage(raw), event: e };
    }))).filter((x): x is NonNullable<typeof x> => x !== null);
    if (decoded.length === 0) return null;
    decoded.sort((a, b) => a.decoded.chunkIndex - b.decoded.chunkIndex);
    const combined = new Uint8Array(decoded.reduce((s, d) => s + d.decoded.payload.length, 0));
    let offset = 0;
    for (const d of decoded) { combined.set(d.decoded.payload, offset); offset += d.decoded.payload.length; }
    return {
      sender: decoded[0].event.sender, recipient: decoded[0].event.recipient,
      text: new TextDecoder().decode(combined),
      timestamp: decoded[0].event.timestamp, messageId: decoded[0].decoded.messageId,
      txSignatures: decoded.map(d => d.event.txSignature || ""),
    };
  }
}
