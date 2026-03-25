import { address, getProgramDerivedAddress } from "@solana/kit";
import { addressToBytes } from "./utils";

const DEFAULT_PROGRAM_ID = "msg1HUokizeZS27dAb4fRZzBeBCnFJ3aYZKuZNhd1Pb";

export async function deriveProfilePda(wallet: string, programId?: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("profile"), addressToBytes(wallet)],
  });
  return pda as string;
}

export async function deriveUsernameLookupPda(usernameHash: Uint8Array, programId?: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("username"), usernameHash],
  });
  return pda as string;
}

export async function deriveChannelMetaPda(channelId: string, programId?: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("channel_meta"), addressToBytes(channelId)],
  });
  return pda as string;
}

export async function deriveServerMetaPda(serverId: string, programId?: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("server_meta"), addressToBytes(serverId)],
  });
  return pda as string;
}

export async function deriveServerAdminPda(serverId: string, member: string, programId?: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("server_admin"), addressToBytes(serverId), addressToBytes(member)],
  });
  return pda as string;
}

export async function deriveServerBanPda(serverId: string, member: string, programId?: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("ban"), addressToBytes(serverId), addressToBytes(member)],
  });
  return pda as string;
}

export async function deriveConfigPda(programId?: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("config")],
  });
  return pda as string;
}

export async function deriveRegistryPda(walletAddress: string, programId?: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("messenger"), addressToBytes(walletAddress)],
  });
  return pda as string;
}

export async function deriveServerPda(serverId: string, programId?: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("server"), addressToBytes(serverId)],
  });
  return pda as string;
}

export async function deriveServerMemberPda(
  serverId: string,
  memberAddress: string,
  programId?: string,
): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [
      new TextEncoder().encode("server_member"),
      addressToBytes(serverId),
      addressToBytes(memberAddress),
    ],
  });
  return pda as string;
}

export async function deriveChannelPda(
  channelId: string,
  version: number = 0,
  programId?: string,
): Promise<string> {
  const versionBytes = new Uint8Array(4);
  new DataView(versionBytes.buffer).setUint32(0, version, true);
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [new TextEncoder().encode("channel"), addressToBytes(channelId), versionBytes],
  });
  return pda as string;
}

export async function deriveChannelMemberPda(
  channelId: string,
  memberAddress: string,
  programId?: string,
): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId ?? DEFAULT_PROGRAM_ID),
    seeds: [
      new TextEncoder().encode("channel_member"),
      addressToBytes(channelId),
      addressToBytes(memberAddress),
    ],
  });
  return pda as string;
}
