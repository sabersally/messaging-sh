use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_lang::solana_program::program::{invoke, invoke_signed};
use anchor_lang::solana_program::system_instruction;


declare_id!("msg1HUokizeZS27dAb4fRZzBeBCnFJ3aYZKuZNhd1Pb");

const MAX_CHANNEL_MEMBERS: usize = 256;
const MAX_SERVER_NAME: usize = 32;
const MAX_CIPHERTEXT: usize = 900;

// Permission bits for ServerAdmin
const PERM_MANAGE_CHANNELS: u32 = 1;
const PERM_MANAGE_MEMBERS: u32 = 2;
const PERM_MANAGE_SERVER: u32 = 4;
const PERM_MANAGE_ROLES: u32 = 8;
const PERM_SEND_MESSAGES: u32 = 16;

#[program]
pub mod messaging_sh {
    use super::*;

    // ========== Platform Config ==========

    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        fee_vault: Pubkey,
        protocol_fee: u64,
    ) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.authority = ctx.accounts.authority.key();
        config.fee_vault = fee_vault;
        config.protocol_fee = protocol_fee;
        config.updated_at = Clock::get()?.unix_timestamp;
        config.server_creation_fee = 0;
        config.channel_creation_fee = 0;
        config.metadata_fee = 0;
        Ok(())
    }

    pub fn update_config(
        ctx: Context<UpdateConfig>,
        fee_vault: Option<Pubkey>,
        protocol_fee: Option<u64>,
        server_creation_fee: Option<u64>,
        channel_creation_fee: Option<u64>,
        metadata_fee: Option<u64>,
    ) -> Result<()> {
        let config = &mut ctx.accounts.config;
        if let Some(v) = fee_vault { config.fee_vault = v; }
        if let Some(f) = protocol_fee { config.protocol_fee = f; }
        if let Some(f) = server_creation_fee { config.server_creation_fee = f; }
        if let Some(f) = channel_creation_fee { config.channel_creation_fee = f; }
        if let Some(f) = metadata_fee { config.metadata_fee = f; }
        config.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    /// Realloc PlatformConfig to include new fee fields (server_creation_fee, channel_creation_fee, metadata_fee).
    /// Only authority can call. New fields default to 0.
    pub fn upgrade_config(ctx: Context<UpgradeConfig>) -> Result<()> {
        let config_info = ctx.accounts.config.to_account_info();

        // Verify authority: read authority pubkey from data (after 8-byte discriminator)
        {
            let data = config_info.try_borrow_data()?;
            require!(data.len() >= 40, MessengerError::Unauthorized);
            let stored_authority = Pubkey::try_from(&data[8..40]).map_err(|_| MessengerError::Unauthorized)?;
            require!(stored_authority == ctx.accounts.authority.key(), MessengerError::Unauthorized);
        }

        let old_size = config_info.data_len();
        let new_size = PlatformConfig::SPACE;

        if old_size < new_size {
            // realloc with zero_init = true so new bytes are zeroed (new fees = 0)
            config_info.realloc(new_size, true)?;

            let rent = Rent::get()?;
            let diff = rent.minimum_balance(new_size).saturating_sub(rent.minimum_balance(old_size));
            if diff > 0 {
                invoke(
                    &system_instruction::transfer(
                        ctx.accounts.payer.key,
                        config_info.key,
                        diff,
                    ),
                    &[
                        ctx.accounts.payer.to_account_info(),
                        config_info,
                        ctx.accounts.system_program.to_account_info(),
                    ],
                )?;
            }
        }

        Ok(())
    }

    // ========== Identity ==========

    pub fn register(ctx: Context<Register>, encryption_pubkey: Pubkey) -> Result<()> {
        let r = &mut ctx.accounts.registry;
        let now = Clock::get()?.unix_timestamp;
        r.owner = ctx.accounts.owner.key();
        r.encryption_key = encryption_pubkey;
        r.min_fee = 0;
        r.created_at = now;
        r.updated_at = now;
        Ok(())
    }

    pub fn update_encryption_key(ctx: Context<UpdateEncryptionKey>, new_key: Pubkey) -> Result<()> {
        let r = &mut ctx.accounts.registry;
        r.encryption_key = new_key;
        r.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    pub fn set_min_fee(ctx: Context<SetMinFee>, min_fee: u64) -> Result<()> {
        let r = &mut ctx.accounts.registry;
        r.min_fee = min_fee;
        r.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    pub fn deregister(_ctx: Context<Deregister>) -> Result<()> {
        Ok(())
    }

    // ========== Direct Messages ==========

    pub fn send_message(
        ctx: Context<SendMessage>,
        recipient: Pubkey,
        ciphertext: Vec<u8>,
        nonce: [u8; 24],
    ) -> Result<()> {
        require!(ciphertext.len() <= MAX_CIPHERTEXT, MessengerError::MessageTooLarge);
        require!(!ciphertext.is_empty(), MessengerError::EmptyMessage);

        let protocol_fee = ctx.accounts.config.protocol_fee;
        if protocol_fee > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.payer.to_account_info(),
                        to: ctx.accounts.fee_vault.to_account_info(),
                    },
                ),
                protocol_fee,
            )?;
        }

        let min_fee = ctx.accounts.recipient_registry.min_fee;
        if min_fee > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.payer.to_account_info(),
                        to: ctx.accounts.recipient_wallet.to_account_info(),
                    },
                ),
                min_fee,
            )?;
        }

        emit!(MessageSent {
            sender: ctx.accounts.sender.key(),
            recipient,
            ciphertext,
            nonce,
            timestamp: Clock::get()?.unix_timestamp,
        });
        Ok(())
    }

    // ========== Servers ==========

    /// Create a server. Creator becomes owner with initial server key.
    /// remaining_accounts[0] = owner's ServerMember PDA.
    pub fn create_server<'info>(
        ctx: Context<'_, '_, 'info, 'info, CreateServer<'info>>,
        server_id: Pubkey,
        name: [u8; MAX_SERVER_NAME],
        owner_key_wrap: Vec<u8>,
        owner_key_nonce: [u8; 24],
    ) -> Result<()> {
        // Charge server creation fee
        let creation_fee = ctx.accounts.config.server_creation_fee;
        if creation_fee > 0 {
            invoke(
                &system_instruction::transfer(
                    ctx.accounts.payer.key,
                    &ctx.accounts.config.fee_vault,
                    creation_fee,
                ),
                &[
                    ctx.accounts.payer.to_account_info(),
                    ctx.accounts.fee_vault.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
            )?;
        }

        let now = Clock::get()?.unix_timestamp;
        let creator = ctx.accounts.creator.key();

        let server = &mut ctx.accounts.server;
        server.server_id = server_id;
        server.owner = creator;
        server.name = name;
        server.created_at = now;
        server.updated_at = now;

        let member_info = &ctx.remaining_accounts[0];
        let initial_wrap = KeyWrap {
            version: 0,
            wrapped_key: owner_key_wrap,
            nonce: owner_key_nonce,
        };
        create_server_member(
            member_info,
            &ctx.accounts.payer.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            ctx.program_id,
            &server_id,
            &creator,
            Role::Owner,
            &[initial_wrap],
            now,
        )?;

        Ok(())
    }

    /// Invite a member to a server. Admin/owner wraps server key(s) for the new member.
    /// remaining_accounts[0] = new member's ServerMember PDA.
    pub fn invite_to_server<'info>(
        ctx: Context<'_, '_, 'info, 'info, InviteToServer<'info>>,
        new_member: Pubkey,
        key_wraps: Vec<Vec<u8>>,
        key_nonces: Vec<[u8; 24]>,
        note: [u8; 32],
    ) -> Result<()> {
        require!(key_wraps.len() == key_nonces.len(), MessengerError::KeyWrapMismatch);

        // Verify inviter is admin or owner
        let inviter_data = ctx.accounts.inviter_member.try_borrow_data()?;
        require!(inviter_data.len() >= 8, MessengerError::InvalidMemberRecord);
        let inviter_record = ServerMember::try_deserialize(&mut &inviter_data[..])?;
        drop(inviter_data);

        // Verify inviter_member PDA matches inviter
        let inviter = ctx.accounts.inviter.key();
        let server_id = ctx.accounts.server.server_id;
        let (expected_inviter_pda, _) = Pubkey::find_program_address(
            &[b"server_member", server_id.as_ref(), inviter.as_ref()],
            ctx.program_id,
        );
        require!(
            ctx.accounts.inviter_member.key() == expected_inviter_pda,
            MessengerError::InvalidMemberRecord
        );
        require!(
            inviter_record.role == Role::Owner as u8 || inviter_record.role == Role::Admin as u8,
            MessengerError::Unauthorized
        );

        // note is stored as event log only (not persisted on-chain)
        emit!(InviteNote {
            server_id,
            member: new_member,
            inviter: inviter,
            note,
        });

        let now = Clock::get()?.unix_timestamp;
        let member_info = &ctx.remaining_accounts[0];

        let wraps: Vec<KeyWrap> = key_wraps.into_iter()
            .zip(key_nonces.into_iter())
            .enumerate()
            .map(|(v, (wrap, nonce))| KeyWrap {
                version: v as u32,
                wrapped_key: wrap,
                nonce,
            })
            .collect();

        create_server_member(
            member_info,
            &ctx.accounts.payer.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            ctx.program_id,
            &server_id,
            &new_member,
            Role::Member,
            &wraps,
            now,
        )?;

        Ok(())
    }

    /// Remove a member from server. Rotates server key.
    /// remaining_accounts: [removed ServerMember, ...remaining ServerMember PDAs]
    pub fn remove_server_member<'info>(
        ctx: Context<'_, '_, 'info, 'info, RemoveServerMember<'info>>,
        removed_member: Pubkey,
        new_key_wraps: Vec<Vec<u8>>,
        new_key_nonces: Vec<[u8; 24]>,
        note: [u8; 32],
    ) -> Result<()> {
        let server = &ctx.accounts.server;
        let admin = ctx.accounts.admin.key();
        let server_id = server.server_id;

        // remaining_accounts = remaining member ServerMember PDAs (including admin's)
        let remaining = &ctx.remaining_accounts;
        require!(remaining.len() >= 1, MessengerError::MemberRecordMismatch);

        // Find and verify admin's ServerMember in remaining_accounts
        let (expected_admin_pda, _) = Pubkey::find_program_address(
            &[b"server_member", server_id.as_ref(), admin.as_ref()],
            ctx.program_id,
        );
        let admin_member_info = remaining.iter()
            .find(|a| a.key() == expected_admin_pda)
            .ok_or(MessengerError::InvalidMemberRecord)?;

        let admin_member_data = admin_member_info.try_borrow_data()?;
        let admin_record = ServerMember::try_deserialize(&mut &admin_member_data[..])?;
        drop(admin_member_data);
        require!(
            admin_record.role == Role::Owner as u8 || admin_record.role == Role::Admin as u8,
            MessengerError::Unauthorized
        );

        require!(removed_member != server.owner, MessengerError::CannotRemoveOwner);

        // removed_member_pda is closed by Anchor via #[account(close = admin)]

        // Append new key wraps to remaining members
        let remaining_members = remaining;
        require!(new_key_wraps.len() == remaining_members.len(), MessengerError::KeyWrapMismatch);
        require!(new_key_nonces.len() == remaining_members.len(), MessengerError::KeyWrapMismatch);

        let new_version = admin_record.key_wraps.len() as u32;

        for (i, member_info) in remaining_members.iter().enumerate() {
            append_server_key_wrap(
                member_info,
                &ctx.accounts.admin.to_account_info(),
                &ctx.accounts.system_program.to_account_info(),
                ctx.program_id,
                &server_id,
                new_version,
                &new_key_wraps[i],
                &new_key_nonces[i],
            )?;
        }

        emit!(RemovalNote {
            server_id,
            member: removed_member,
            admin,
            note,
        });

        Ok(())
    }

    /// Leave a server voluntarily. Rotates server key for remaining members.
    /// remaining_accounts: [my ServerMember, ...remaining ServerMember PDAs]
    /// The leaving member generates a new key and wraps it for everyone else before leaving.
    pub fn leave_server<'info>(
        ctx: Context<'_, '_, 'info, 'info, LeaveServer<'info>>,
        new_key_wraps: Vec<Vec<u8>>,
        new_key_nonces: Vec<[u8; 24]>,
    ) -> Result<()> {
        let server = &ctx.accounts.server;
        let member = ctx.accounts.member.key();
        let server_id = server.server_id;

        require!(member != server.owner, MessengerError::CannotRemoveOwner);

        // member_pda is closed by Anchor via #[account(close = member)]
        let new_version = ctx.accounts.member_pda.key_wraps.len() as u32;

        // remaining_accounts = remaining member ServerMember PDAs
        let remaining = &ctx.remaining_accounts;
        require!(new_key_wraps.len() == remaining.len(), MessengerError::KeyWrapMismatch);
        require!(new_key_nonces.len() == remaining.len(), MessengerError::KeyWrapMismatch);

        for (i, member_info) in remaining.iter().enumerate() {
            append_server_key_wrap(
                member_info,
                &ctx.accounts.member.to_account_info(),
                &ctx.accounts.system_program.to_account_info(),
                ctx.program_id,
                &server_id,
                new_version,
                &new_key_wraps[i],
                &new_key_nonces[i],
            )?;
        }

        Ok(())
    }

    pub fn update_server(ctx: Context<UpdateServer>, name: [u8; MAX_SERVER_NAME]) -> Result<()> {
        let server = &mut ctx.accounts.server;
        server.name = name;
        server.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    /// Close a server. Only owner. Closes all ServerMembers via remaining_accounts.
    /// NOTE: Uses manual lamport manipulation for ServerMember closes, but this is safe
    /// because there are NO CPI transfers in this instruction. The balance check bug only
    /// occurs when manual lamport changes are mixed with CPI in the same instruction.
    pub fn close_server<'info>(
        ctx: Context<'_, '_, 'info, 'info, CloseServer<'info>>,
        member_pubkeys: Vec<Pubkey>,
    ) -> Result<()> {
        let server = &ctx.accounts.server;
        let server_id = server.server_id;
        let remaining = &ctx.remaining_accounts;

        require!(remaining.len() == member_pubkeys.len(), MessengerError::MemberRecordMismatch);

        for (i, member) in member_pubkeys.iter().enumerate() {
            close_server_member(
                &remaining[i],
                &ctx.accounts.owner.to_account_info(),
                ctx.program_id,
                &server_id,
                member,
            )?;
        }

        Ok(())
    }

    // ========== Channels ==========

    /// Create a channel. Standalone (no server) or within a server.
    /// For server channels: remaining_accounts[0] = creator's ServerMember PDA (for auth),
    ///   then ChannelMember PDAs for private channels.
    /// For standalone: remaining_accounts = ChannelMember PDAs.
    pub fn create_channel<'info>(
        ctx: Context<'_, '_, 'info, 'info, CreateChannel<'info>>,
        channel_id: Pubkey,
        server_id: Option<Pubkey>,
        channel_type: u8,
        members: Vec<Pubkey>,
        key_wraps: Vec<Vec<u8>>,
        key_nonces: Vec<[u8; 24]>,
    ) -> Result<()> {
        // Charge channel creation fee
        let creation_fee = ctx.accounts.config.channel_creation_fee;
        if creation_fee > 0 {
            invoke(
                &system_instruction::transfer(
                    ctx.accounts.payer.key,
                    &ctx.accounts.config.fee_vault,
                    creation_fee,
                ),
                &[
                    ctx.accounts.payer.to_account_info(),
                    ctx.accounts.fee_vault.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
            )?;
        }

        let creator = ctx.accounts.creator.key();
        let now = Clock::get()?.unix_timestamp;

        if channel_type == ChannelType::Public as u8 {
            require!(server_id.is_some(), MessengerError::PublicRequiresServer);
        }

        // If server channel, verify creator is a server member
        let mut remaining_offset = 0;
        if let Some(sid) = server_id {
            let remaining = &ctx.remaining_accounts;
            require!(!remaining.is_empty(), MessengerError::MemberRecordMismatch);

            let creator_member_info = &remaining[0];
            let (expected_pda, _) = Pubkey::find_program_address(
                &[b"server_member", sid.as_ref(), creator.as_ref()],
                ctx.program_id,
            );
            require!(
                creator_member_info.key() == expected_pda,
                MessengerError::InvalidMemberRecord
            );
            // Account exists + correct PDA = creator is a server member
            remaining_offset = 1;
        }

        let is_private = channel_type == ChannelType::Private as u8;

        if is_private {
            require!(!members.is_empty(), MessengerError::EmptyGroup);
            require!(members.len() <= MAX_CHANNEL_MEMBERS, MessengerError::TooManyMembers);
            require!(members.contains(&creator), MessengerError::CreatorNotInMembers);
            require!(key_wraps.len() == members.len(), MessengerError::KeyWrapMismatch);
            require!(key_nonces.len() == members.len(), MessengerError::KeyWrapMismatch);

            let remaining = &ctx.remaining_accounts[remaining_offset..];
            require!(remaining.len() == members.len(), MessengerError::MemberRecordMismatch);

            for (i, member) in members.iter().enumerate() {
                let record_info = &remaining[i];
                let initial_wrap = KeyWrap {
                    version: 0,
                    wrapped_key: key_wraps[i].clone(),
                    nonce: key_nonces[i],
                };
                create_channel_member(
                    record_info,
                    &ctx.accounts.payer.to_account_info(),
                    &ctx.accounts.system_program.to_account_info(),
                    ctx.program_id,
                    &channel_id,
                    member,
                    &[initial_wrap],
                    now,
                )?;
            }
        }

        let channel = &mut ctx.accounts.channel;
        channel.channel_id = channel_id;
        channel.server_id = server_id;
        channel.creator = creator;
        channel.version = 0;
        channel.channel_type = channel_type;
        channel.members = if is_private { members } else { vec![] };
        channel.created_at = now;
        channel.updated_at = now;

        Ok(())
    }

    /// Send a message to a channel.
    /// key_version: which key version was used to encrypt (server key version for public, channel version for private).
    /// For public channels: remaining_accounts[0] = sender's ServerMember PDA.
    pub fn send_channel_message<'info>(
        ctx: Context<'_, '_, 'info, 'info, SendChannelMessage<'info>>,
        ciphertext: Vec<u8>,
        nonce: [u8; 24],
        key_version: u32,
    ) -> Result<()> {
        require!(ciphertext.len() <= MAX_CIPHERTEXT, MessengerError::MessageTooLarge);
        require!(!ciphertext.is_empty(), MessengerError::EmptyMessage);

        let channel = &ctx.accounts.channel;
        let sender = ctx.accounts.sender.key();

        if channel.channel_type == ChannelType::Private as u8 {
            require!(channel.members.contains(&sender), MessengerError::NotGroupMember);
        } else {
            // Public channel — verify sender is a server member
            let server_id = channel.server_id.ok_or(MessengerError::PublicRequiresServer)?;
            let remaining = &ctx.remaining_accounts;
            require!(!remaining.is_empty(), MessengerError::MemberRecordMismatch);
            let (expected_pda, _) = Pubkey::find_program_address(
                &[b"server_member", server_id.as_ref(), sender.as_ref()],
                ctx.program_id,
            );
            require!(remaining[0].key() == expected_pda, MessengerError::NotGroupMember);
            // Account must exist (non-zero lamports)
            require!(remaining[0].lamports() > 0, MessengerError::NotGroupMember);
        }

        let protocol_fee = ctx.accounts.config.protocol_fee;
        if protocol_fee > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.payer.to_account_info(),
                        to: ctx.accounts.fee_vault.to_account_info(),
                    },
                ),
                protocol_fee,
            )?;
        }

        emit!(ChannelMessageSent {
            sender,
            channel_id: channel.channel_id,
            version: channel.version,
            key_version,
            ciphertext,
            nonce,
            timestamp: Clock::get()?.unix_timestamp,
        });
        Ok(())
    }

    /// Add members to a private/standalone channel.
    /// remaining_accounts: new ChannelMember PDAs.
    pub fn add_channel_members<'info>(
        ctx: Context<'_, '_, 'info, 'info, AddChannelMembers<'info>>,
        new_members: Vec<Pubkey>,
        key_wraps: Vec<Vec<Vec<u8>>>,
        key_nonces: Vec<Vec<[u8; 24]>>,
    ) -> Result<()> {
        let channel = &mut ctx.accounts.channel;
        require!(channel.channel_type == ChannelType::Private as u8, MessengerError::PublicNoMembers);

        let current_count = channel.members.len();
        require!(!new_members.is_empty(), MessengerError::EmptyGroup);
        require!(current_count + new_members.len() <= MAX_CHANNEL_MEMBERS, MessengerError::TooManyMembers);
        require!(key_wraps.len() == new_members.len(), MessengerError::KeyWrapMismatch);
        require!(key_nonces.len() == new_members.len(), MessengerError::KeyWrapMismatch);

        for m in &new_members {
            require!(!channel.members.contains(m), MessengerError::AlreadyMember);
        }

        let remaining = &ctx.remaining_accounts;
        require!(remaining.len() == new_members.len(), MessengerError::MemberRecordMismatch);

        let now = Clock::get()?.unix_timestamp;
        let channel_id = channel.channel_id;

        for (i, member) in new_members.iter().enumerate() {
            let record_info = &remaining[i];
            require!(key_wraps[i].len() == key_nonces[i].len(), MessengerError::KeyWrapMismatch);

            let wraps: Vec<KeyWrap> = key_wraps[i].iter()
                .zip(key_nonces[i].iter())
                .enumerate()
                .map(|(v, (wrap, nonce))| KeyWrap {
                    version: v as u32,
                    wrapped_key: wrap.clone(),
                    nonce: *nonce,
                })
                .collect();

            create_channel_member(
                record_info,
                &ctx.accounts.payer.to_account_info(),
                &ctx.accounts.system_program.to_account_info(),
                ctx.program_id,
                &channel_id,
                member,
                &wraps,
                now,
            )?;
        }

        // Realloc channel to fit new members
        let new_total = current_count + new_members.len();
        let needed_space = Channel::space(new_total);
        let channel_info = channel.to_account_info();
        let current_space = channel_info.data_len();
        if needed_space > current_space {
            let rent = Rent::get()?;
            let diff = rent.minimum_balance(needed_space).saturating_sub(rent.minimum_balance(current_space));
            if diff > 0 {
                invoke(
                    &system_instruction::transfer(
                        ctx.accounts.payer.key,
                        channel_info.key,
                        diff,
                    ),
                    &[
                        ctx.accounts.payer.to_account_info(),
                        channel_info.clone(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                )?;
            }
            channel_info.realloc(needed_space, false)?;
        }

        channel.members.extend(new_members);
        channel.updated_at = now;
        Ok(())
    }

    /// Remove a single member from a private/standalone channel. Rotates channel key.
    /// Uses Anchor #[account(close)] for the removed member's PDA to avoid mixing
    /// manual lamport manipulation with CPI (which causes runtime balance check failures).
    /// To remove multiple members, call this instruction once per member.
    /// remaining_accounts: remaining ChannelMember PDAs (for key wrap append).
    pub fn remove_channel_member<'info>(
        ctx: Context<'_, '_, 'info, 'info, RemoveChannelMember<'info>>,
        removed_member: Pubkey,
        new_key_wraps: Vec<Vec<u8>>,
        new_key_nonces: Vec<[u8; 24]>,
    ) -> Result<()> {
        let old_channel = &ctx.accounts.old_channel;
        let creator = ctx.accounts.creator.key();

        require!(old_channel.channel_type == ChannelType::Private as u8, MessengerError::PublicNoMembers);
        require!(removed_member != creator, MessengerError::CreatorNotInMembers);
        require!(old_channel.members.contains(&removed_member), MessengerError::NotGroupMember);

        let new_members: Vec<Pubkey> = old_channel.members.iter()
            .filter(|m| **m != removed_member)
            .cloned()
            .collect();

        require!(!new_members.is_empty(), MessengerError::EmptyGroup);
        require!(new_key_wraps.len() == new_members.len(), MessengerError::KeyWrapMismatch);
        require!(new_key_nonces.len() == new_members.len(), MessengerError::KeyWrapMismatch);

        let remaining = &ctx.remaining_accounts;
        require!(remaining.len() == new_members.len(), MessengerError::MemberRecordMismatch);

        let channel_id = old_channel.channel_id;
        let new_version = old_channel.version + 1;

        // removed_member_pda is closed by Anchor via #[account(close = payer)]
        // This happens in the exit handler AFTER all CPI, avoiding the balance check bug.

        for (i, member) in new_members.iter().enumerate() {
            append_channel_key_wrap(
                &remaining[i],
                &ctx.accounts.payer.to_account_info(),
                &ctx.accounts.system_program.to_account_info(),
                ctx.program_id,
                &channel_id,
                member,
                new_version,
                &new_key_wraps[i],
                &new_key_nonces[i],
            )?;
        }

        let new_channel = &mut ctx.accounts.new_channel;
        let now = Clock::get()?.unix_timestamp;
        new_channel.channel_id = channel_id;
        new_channel.server_id = old_channel.server_id;
        new_channel.creator = creator;
        new_channel.version = new_version;
        new_channel.channel_type = old_channel.channel_type;
        new_channel.members = new_members;
        new_channel.created_at = now;
        new_channel.updated_at = now;

        Ok(())
    }

    /// Close a channel. Creator only.
    /// remaining_accounts: all ChannelMember PDAs (private channels only).
    /// NOTE: Safe to use manual lamport manipulation here — no CPI in this instruction.
    pub fn close_channel<'info>(
        ctx: Context<'_, '_, 'info, 'info, CloseChannel<'info>>,
    ) -> Result<()> {
        let channel = &ctx.accounts.channel;
        let channel_id = channel.channel_id;

        if channel.channel_type == ChannelType::Private as u8 {
            let members = &channel.members;
            let remaining = &ctx.remaining_accounts;
            require!(remaining.len() == members.len(), MessengerError::MemberRecordMismatch);

            for (i, member) in members.iter().enumerate() {
                close_channel_member(
                    &remaining[i],
                    &ctx.accounts.creator.to_account_info(),
                    ctx.program_id,
                    &channel_id,
                    member,
                )?;
            }
        }

        Ok(())
    }

    // ========== V2: Profiles ==========

    /// Create a profile with username. Also creates UsernameLookup PDA for uniqueness.
    /// remaining_accounts[0] = UsernameLookup PDA (uninitialized).
    /// remaining_accounts[1+] = principal wallet (Signer) — required if principal is Some.
    pub fn set_profile<'info>(
        ctx: Context<'_, '_, 'info, 'info, SetProfile<'info>>,
        username: [u8; 32],
        principal: Option<Pubkey>,
        metadata_uri: Vec<u8>,
    ) -> Result<()> {
        // Charge metadata fee
        let metadata_fee = ctx.accounts.config.metadata_fee;
        if metadata_fee > 0 {
            invoke(
                &system_instruction::transfer(
                    ctx.accounts.payer.key,
                    &ctx.accounts.config.fee_vault,
                    metadata_fee,
                ),
                &[
                    ctx.accounts.payer.to_account_info(),
                    ctx.accounts.fee_vault.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
            )?;
        }

        let now = Clock::get()?.unix_timestamp;
        let owner = ctx.accounts.owner.key();

        // Compute username hash = sha256(lowercase(username))
        let mut lower = username;
        for b in lower.iter_mut() {
            if *b >= b'A' && *b <= b'Z' {
                *b += 32;
            }
        }
        let username_hash: [u8; 32] = solana_sha256_hasher::hash(&lower).to_bytes();

        // Create UsernameLookup PDA via invoke_signed
        let lookup_info = &ctx.remaining_accounts[0];
        let (expected_lookup, lookup_bump) = Pubkey::find_program_address(
            &[b"username", username_hash.as_ref()],
            ctx.program_id,
        );
        require!(lookup_info.key() == expected_lookup, MessengerError::InvalidUsernameLookup);

        let lookup_space = UsernameLookup::SPACE;
        let lookup_rent = Rent::get()?.minimum_balance(lookup_space);
        let lookup_seeds: &[&[u8]] = &[b"username", username_hash.as_ref(), &[lookup_bump]];

        invoke_signed(
            &system_instruction::create_account(
                ctx.accounts.payer.key,
                lookup_info.key,
                lookup_rent,
                lookup_space as u64,
                ctx.program_id,
            ),
            &[
                ctx.accounts.payer.to_account_info(),
                lookup_info.clone(),
                ctx.accounts.system_program.to_account_info(),
            ],
            &[lookup_seeds],
        )?;

        // Write UsernameLookup data
        let lookup = UsernameLookup {
            username_hash,
            owner,
        };
        let mut data = lookup_info.try_borrow_mut_data()?;
        let mut writer = &mut data[..];
        lookup.try_serialize(&mut writer)?;
        drop(data);

        // Verify principal co-signs if provided
        if let Some(principal_key) = principal {
            let principal_account = ctx.remaining_accounts.iter()
                .find(|a| a.key() == principal_key)
                .ok_or(MessengerError::PrincipalNotSigner)?;
            require!(principal_account.is_signer, MessengerError::PrincipalNotSigner);
        }

        // Fill profile
        let profile = &mut ctx.accounts.profile;
        profile.username = username;
        profile.principal = principal;
        profile.metadata_uri = metadata_uri;
        profile.created_at = now;
        profile.updated_at = now;

        Ok(())
    }

    /// Update metadata_uri (NOT username or principal). Handles realloc if URI length changes.
    pub fn update_profile<'info>(
        ctx: Context<'_, '_, 'info, 'info, UpdateProfileV3<'info>>,
        metadata_uri: Vec<u8>,
    ) -> Result<()> {
        let profile = &mut ctx.accounts.profile;
        let profile_info = profile.to_account_info();

        // Calculate new space needed
        let new_space = Profile::base_space() + metadata_uri.len();
        let old_size = profile_info.data_len();

        if new_space != old_size {
            profile_info.realloc(new_space, false)?;
            let rent = Rent::get()?;
            let new_rent = rent.minimum_balance(new_space);
            let old_rent = rent.minimum_balance(old_size);
            if new_rent > old_rent {
                // Growing: payer tops up rent
                invoke(
                    &system_instruction::transfer(
                        ctx.accounts.payer.key,
                        profile_info.key,
                        new_rent - old_rent,
                    ),
                    &[
                        ctx.accounts.payer.to_account_info(),
                        profile_info.clone(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                )?;
            } else if old_rent > new_rent {
                // Shrinking: refund excess rent to payer
                let diff = old_rent - new_rent;
                **profile_info.try_borrow_mut_lamports()? -= diff;
                **ctx.accounts.payer.to_account_info().try_borrow_mut_lamports()? += diff;
            }
        }

        profile.metadata_uri = metadata_uri;
        profile.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    /// Update the principal (human owner) of a profile.
    /// Requires BOTH the profile owner AND the new principal to sign.
    /// Pass None to remove principal (become a "human" profile).
    /// remaining_accounts[0] = new principal wallet (Signer) — required if new_principal is Some.
    pub fn update_principal<'info>(
        ctx: Context<'_, '_, 'info, 'info, UpdatePrincipal<'info>>,
        new_principal: Option<Pubkey>,
    ) -> Result<()> {
        if let Some(principal_key) = new_principal {
            let principal_account = ctx.remaining_accounts.iter()
                .find(|a| a.key() == principal_key)
                .ok_or(MessengerError::PrincipalNotSigner)?;
            require!(principal_account.is_signer, MessengerError::PrincipalNotSigner);
        }

        let profile = &mut ctx.accounts.profile;
        profile.principal = new_principal;
        profile.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    /// Delete profile and username lookup. Rent returned to owner.
    /// remaining_accounts[0] = UsernameLookup PDA (mut)
    pub fn delete_profile<'info>(
        ctx: Context<'_, '_, 'info, 'info, DeleteProfile<'info>>,
    ) -> Result<()> {
        let profile = &ctx.accounts.profile;

        // Compute username hash to verify lookup PDA
        let mut lower = profile.username;
        for b in lower.iter_mut() {
            if *b >= b'A' && *b <= b'Z' { *b += 32; }
        }
        let username_hash: [u8; 32] = solana_sha256_hasher::hash(&lower).to_bytes();

        require!(!ctx.remaining_accounts.is_empty(), MessengerError::MemberRecordMismatch);
        let lookup_info = &ctx.remaining_accounts[0];
        let (expected, _) = Pubkey::find_program_address(
            &[b"username", username_hash.as_ref()],
            ctx.program_id,
        );
        require!(lookup_info.key() == expected, MessengerError::InvalidUsernameLookup);
        require!(lookup_info.owner == ctx.program_id, MessengerError::InvalidUsernameLookup);

        // Close lookup PDA
        let lookup_lamports = lookup_info.lamports();
        **lookup_info.try_borrow_mut_lamports()? = 0;
        let owner_info = ctx.accounts.owner.to_account_info();
        **owner_info.try_borrow_mut_lamports()? = owner_info.lamports().checked_add(lookup_lamports).unwrap();
        lookup_info.assign(&anchor_lang::solana_program::system_program::ID);
        lookup_info.realloc(0, false)?;

        // Profile PDA is closed by Anchor's #[account(close = owner)]
        Ok(())
    }

    // ========== V3: Key Rewrapping (crypto recovery) ==========

    /// Rewrap server keys for a member whose encryption key changed.
    /// Any server member with valid wraps can call this to help recover a peer.
    /// The caller decrypts the server keys locally, re-encrypts for the target's
    /// new encryption pubkey, and submits the new wraps.
    pub fn rewrap_server_keys(
        ctx: Context<RewrapServerKeys>,
        _member: Pubkey,
        new_key_wraps: Vec<Vec<u8>>,
        new_key_nonces: Vec<[u8; 24]>,
    ) -> Result<()> {
        let target = &mut ctx.accounts.target_member;

        require!(
            new_key_wraps.len() == target.key_wraps.len(),
            MessengerError::KeyWrapMismatch
        );
        require!(
            new_key_nonces.len() == target.key_wraps.len(),
            MessengerError::KeyWrapMismatch
        );

        // Replace wraps in-place, preserving version numbers
        for (i, wrap) in target.key_wraps.iter_mut().enumerate() {
            wrap.wrapped_key = new_key_wraps[i].clone();
            wrap.nonce = new_key_nonces[i];
        }

        Ok(())
    }

    /// Rewrap channel keys for a member whose encryption key changed.
    /// Any channel member with valid wraps can call this.
    pub fn rewrap_channel_keys(
        ctx: Context<RewrapChannelKeys>,
        _member: Pubkey,
        new_key_wraps: Vec<Vec<u8>>,
        new_key_nonces: Vec<[u8; 24]>,
    ) -> Result<()> {
        let target = &mut ctx.accounts.target_member;

        require!(
            new_key_wraps.len() == target.key_wraps.len(),
            MessengerError::KeyWrapMismatch
        );
        require!(
            new_key_nonces.len() == target.key_wraps.len(),
            MessengerError::KeyWrapMismatch
        );

        for (i, wrap) in target.key_wraps.iter_mut().enumerate() {
            wrap.wrapped_key = new_key_wraps[i].clone();
            wrap.nonce = new_key_nonces[i];
        }

        Ok(())
    }

    // ========== V2: Channel Metadata ==========

    /// Set channel metadata. Creator only.
    pub fn set_channel_meta<'info>(
        ctx: Context<'_, '_, 'info, 'info, SetChannelMeta<'info>>,
        name: [u8; 32],
        description: [u8; 128],
        icon_uri: [u8; 128],
    ) -> Result<()> {
        // Verify caller is channel creator
        require!(
            ctx.accounts.authority.key() == ctx.accounts.channel.creator,
            MessengerError::Unauthorized
        );

        // Charge metadata fee
        let metadata_fee = ctx.accounts.config.metadata_fee;
        if metadata_fee > 0 {
            invoke(
                &system_instruction::transfer(
                    ctx.accounts.payer.key,
                    &ctx.accounts.config.fee_vault,
                    metadata_fee,
                ),
                &[
                    ctx.accounts.payer.to_account_info(),
                    ctx.accounts.fee_vault.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
            )?;
        }

        let meta = &mut ctx.accounts.channel_meta;
        meta.channel_id = ctx.accounts.channel.channel_id;
        meta.name = name;
        meta.description = description;
        meta.icon_uri = icon_uri;
        meta.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    /// Update channel metadata. Creator only.
    pub fn update_channel_meta(
        ctx: Context<UpdateChannelMeta>,
        name: [u8; 32],
        description: [u8; 128],
        icon_uri: [u8; 128],
    ) -> Result<()> {
        require!(
            ctx.accounts.authority.key() == ctx.accounts.channel.creator,
            MessengerError::Unauthorized
        );

        let meta = &mut ctx.accounts.channel_meta;
        meta.name = name;
        meta.description = description;
        meta.icon_uri = icon_uri;
        meta.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    // ========== V2: Server Metadata ==========

    /// Set server metadata. Owner or admin with MANAGE_SERVER.
    /// remaining_accounts[0] = ServerAdmin PDA (optional, if caller is not owner).
    pub fn set_server_meta<'info>(
        ctx: Context<'_, '_, 'info, 'info, SetServerMeta<'info>>,
        description: [u8; 128],
        icon_uri: [u8; 128],
        website: [u8; 128],
    ) -> Result<()> {
        let server = &ctx.accounts.server;
        check_server_authority(
            &ctx.accounts.authority.key(),
            &server.owner,
            ctx.remaining_accounts,
            ctx.program_id,
            &server.server_id,
            PERM_MANAGE_SERVER,
        )?;

        // Charge metadata fee
        let metadata_fee = ctx.accounts.config.metadata_fee;
        if metadata_fee > 0 {
            invoke(
                &system_instruction::transfer(
                    ctx.accounts.payer.key,
                    &ctx.accounts.config.fee_vault,
                    metadata_fee,
                ),
                &[
                    ctx.accounts.payer.to_account_info(),
                    ctx.accounts.fee_vault.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
            )?;
        }

        let meta = &mut ctx.accounts.server_meta;
        meta.server_id = server.server_id;
        meta.description = description;
        meta.icon_uri = icon_uri;
        meta.website = website;
        meta.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    /// Update server metadata. Owner or admin with MANAGE_SERVER.
    /// remaining_accounts[0] = ServerAdmin PDA (optional, if caller is not owner).
    pub fn update_server_meta<'info>(
        ctx: Context<'_, '_, 'info, 'info, UpdateServerMeta<'info>>,
        description: [u8; 128],
        icon_uri: [u8; 128],
        website: [u8; 128],
    ) -> Result<()> {
        let server = &ctx.accounts.server;
        check_server_authority(
            &ctx.accounts.authority.key(),
            &server.owner,
            ctx.remaining_accounts,
            ctx.program_id,
            &server.server_id,
            PERM_MANAGE_SERVER,
        )?;

        let meta = &mut ctx.accounts.server_meta;
        meta.description = description;
        meta.icon_uri = icon_uri;
        meta.website = website;
        meta.updated_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    // ========== V2: Admin Permissions ==========

    /// Grant permissions to a server member. Owner or admin with MANAGE_ROLES.
    /// remaining_accounts[0] = Granter's ServerAdmin PDA (optional, if caller is not owner).
    pub fn grant_permissions<'info>(
        ctx: Context<'_, '_, 'info, 'info, GrantPermissions<'info>>,
        _server_id: Pubkey,
        _member: Pubkey,
        permissions: u32,
    ) -> Result<()> {
        let server = &ctx.accounts.server;
        check_server_authority(
            &ctx.accounts.authority.key(),
            &server.owner,
            ctx.remaining_accounts,
            ctx.program_id,
            &server.server_id,
            PERM_MANAGE_ROLES,
        )?;

        let admin = &mut ctx.accounts.admin_record;
        admin.server_id = server.server_id;
        admin.member = _member;
        admin.permissions = permissions;
        admin.granted_by = ctx.accounts.authority.key();
        admin.granted_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    /// Revoke permissions from a server member. Owner or admin with MANAGE_ROLES.
    /// remaining_accounts[0] = Revoker's ServerAdmin PDA (optional, if caller is not owner).
    pub fn revoke_permissions<'info>(
        ctx: Context<'_, '_, 'info, 'info, RevokePermissions<'info>>,
        _server_id: Pubkey,
        _member: Pubkey,
    ) -> Result<()> {
        let server = &ctx.accounts.server;
        check_server_authority(
            &ctx.accounts.authority.key(),
            &server.owner,
            ctx.remaining_accounts,
            ctx.program_id,
            &server.server_id,
            PERM_MANAGE_ROLES,
        )?;
        // admin_record is closed by Anchor via #[account(close = authority)]
        Ok(())
    }

}

// ========== Account Contexts ==========

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(init, payer = payer, space = PlatformConfig::SPACE, seeds = [b"config"], bump)]
    pub config: Account<'info, PlatformConfig>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    #[account(mut, seeds = [b"config"], bump, has_one = authority)]
    pub config: Account<'info, PlatformConfig>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
pub struct UpgradeConfig<'info> {
    /// CHECK: Manually verified as PlatformConfig PDA; deserialized manually to support pre-upgrade size.
    #[account(mut, seeds = [b"config"], bump)]
    pub config: AccountInfo<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Register<'info> {
    #[account(init, payer = payer, space = 8 + 32 + 32 + 8 + 8 + 8, seeds = [b"messenger", owner.key().as_ref()], bump)]
    pub registry: Account<'info, EncryptionRegistry>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateEncryptionKey<'info> {
    #[account(mut, seeds = [b"messenger", owner.key().as_ref()], bump, has_one = owner)]
    pub registry: Account<'info, EncryptionRegistry>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct SetMinFee<'info> {
    #[account(mut, seeds = [b"messenger", owner.key().as_ref()], bump, has_one = owner)]
    pub registry: Account<'info, EncryptionRegistry>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct Deregister<'info> {
    #[account(mut, seeds = [b"messenger", owner.key().as_ref()], bump, has_one = owner, close = owner)]
    pub registry: Account<'info, EncryptionRegistry>,
    #[account(mut)]
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct SendMessage<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub sender: Signer<'info>,
    #[account(seeds = [b"config"], bump)]
    pub config: Account<'info, PlatformConfig>,
    /// CHECK: validated against config
    #[account(mut, constraint = fee_vault.key() == config.fee_vault @ MessengerError::InvalidFeeVault)]
    pub fee_vault: AccountInfo<'info>,
    #[account(seeds = [b"messenger", recipient_registry.owner.as_ref()], bump)]
    pub recipient_registry: Account<'info, EncryptionRegistry>,
    /// CHECK: validated as registry owner
    #[account(mut, constraint = recipient_wallet.key() == recipient_registry.owner @ MessengerError::InvalidRecipient)]
    pub recipient_wallet: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

// --- Server contexts ---

#[derive(Accounts)]
#[instruction(server_id: Pubkey)]
pub struct CreateServer<'info> {
    #[account(init, payer = payer, space = Server::SPACE, seeds = [b"server", server_id.as_ref()], bump)]
    pub server: Account<'info, Server>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub creator: Signer<'info>,
    #[account(seeds = [b"config"], bump)]
    pub config: Account<'info, PlatformConfig>,
    /// CHECK: validated against config
    #[account(mut, constraint = fee_vault.key() == config.fee_vault @ MessengerError::InvalidFeeVault)]
    pub fee_vault: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InviteToServer<'info> {
    pub server: Account<'info, Server>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub inviter: Signer<'info>,
    /// CHECK: verified in instruction via PDA derivation
    pub inviter_member: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(removed_member: Pubkey)]
pub struct RemoveServerMember<'info> {
    pub server: Account<'info, Server>,
    #[account(mut)]
    pub admin: Signer<'info>,
    /// The removed member's ServerMember PDA — closed by Anchor
    #[account(
        mut,
        close = admin,
        seeds = [b"server_member", server.server_id.as_ref(), removed_member.as_ref()],
        bump,
    )]
    pub removed_member_pda: Account<'info, ServerMember>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct LeaveServer<'info> {
    pub server: Account<'info, Server>,
    #[account(mut)]
    pub member: Signer<'info>,
    /// The leaving member's ServerMember PDA — closed by Anchor
    #[account(
        mut,
        close = member,
        seeds = [b"server_member", server.server_id.as_ref(), member.key().as_ref()],
        bump,
    )]
    pub member_pda: Account<'info, ServerMember>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateServer<'info> {
    #[account(mut, has_one = owner)]
    pub server: Account<'info, Server>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct CloseServer<'info> {
    #[account(mut, has_one = owner, close = owner)]
    pub server: Account<'info, Server>,
    #[account(mut)]
    pub owner: Signer<'info>,
}

// --- Channel contexts ---

#[derive(Accounts)]
#[instruction(channel_id: Pubkey, server_id: Option<Pubkey>, channel_type: u8, members: Vec<Pubkey>)]
pub struct CreateChannel<'info> {
    #[account(
        init, payer = payer,
        space = if channel_type == 1 { Channel::space_public() } else { Channel::space(members.len()) },
        seeds = [b"channel", channel_id.as_ref(), &0u32.to_le_bytes()],
        bump,
    )]
    pub channel: Account<'info, Channel>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub creator: Signer<'info>,
    #[account(seeds = [b"config"], bump)]
    pub config: Account<'info, PlatformConfig>,
    /// CHECK: validated against config
    #[account(mut, constraint = fee_vault.key() == config.fee_vault @ MessengerError::InvalidFeeVault)]
    pub fee_vault: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SendChannelMessage<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub sender: Signer<'info>,
    pub channel: Account<'info, Channel>,
    #[account(seeds = [b"config"], bump)]
    pub config: Account<'info, PlatformConfig>,
    /// CHECK: validated against config
    #[account(mut, constraint = fee_vault.key() == config.fee_vault @ MessengerError::InvalidFeeVault)]
    pub fee_vault: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AddChannelMembers<'info> {
    #[account(mut, has_one = creator)]
    pub channel: Account<'info, Channel>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub creator: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(removed_member: Pubkey)]
pub struct RemoveChannelMember<'info> {
    #[account(mut, has_one = creator, close = creator)]
    pub old_channel: Account<'info, Channel>,
    #[account(
        init, payer = payer,
        space = Channel::space(old_channel.members.len().saturating_sub(1)),
        seeds = [
            b"channel",
            old_channel.channel_id.as_ref(),
            &(old_channel.version + 1).to_le_bytes(),
        ],
        bump,
    )]
    pub new_channel: Account<'info, Channel>,
    /// The removed member's ChannelMember PDA — closed by Anchor (not manual lamport manipulation)
    /// to avoid mixing manual lamport changes with CPI rent transfers.
    #[account(
        mut,
        close = payer,
        seeds = [b"channel_member", old_channel.channel_id.as_ref(), removed_member.as_ref()],
        bump,
    )]
    pub removed_member_pda: Account<'info, ChannelMember>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub creator: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseChannel<'info> {
    #[account(mut, has_one = creator, close = creator)]
    pub channel: Account<'info, Channel>,
    #[account(mut)]
    pub creator: Signer<'info>,
}

// --- V2: Profile contexts ---

/// NOTE: Profile no longer stores `owner` — it's implicit from the PDA seed ["profile", owner].
/// Anchor's `has_one = owner` won't work, but the seed constraint already verifies ownership.
#[derive(Accounts)]
#[instruction(username: [u8; 32], principal: Option<Pubkey>, metadata_uri: Vec<u8>)]
pub struct SetProfile<'info> {
    #[account(
        init, payer = payer,
        space = Profile::space(metadata_uri.len()),
        seeds = [b"profile", owner.key().as_ref()],
        bump,
    )]
    pub profile: Account<'info, Profile>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump)]
    pub config: Account<'info, PlatformConfig>,
    /// CHECK: validated against config
    #[account(mut, constraint = fee_vault.key() == config.fee_vault @ MessengerError::InvalidFeeVault)]
    pub fee_vault: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateProfileV3<'info> {
    #[account(mut, seeds = [b"profile", owner.key().as_ref()], bump)]
    pub profile: Account<'info, Profile>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdatePrincipal<'info> {
    #[account(mut, seeds = [b"profile", owner.key().as_ref()], bump)]
    pub profile: Account<'info, Profile>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct DeleteProfile<'info> {
    #[account(mut, close = owner, seeds = [b"profile", owner.key().as_ref()], bump)]
    pub profile: Account<'info, Profile>,
    #[account(mut)]
    pub owner: Signer<'info>,
}

// --- V3: Key Rewrap contexts ---

#[derive(Accounts)]
#[instruction(member: Pubkey)]
pub struct RewrapServerKeys<'info> {
    pub server: Account<'info, Server>,
    pub caller: Signer<'info>,
    /// Caller's ServerMember PDA — proves they're in the server
    #[account(
        seeds = [b"server_member", server.server_id.as_ref(), caller.key().as_ref()],
        bump,
    )]
    pub caller_member: Account<'info, ServerMember>,
    /// Target member's ServerMember PDA — wraps will be replaced
    #[account(
        mut,
        seeds = [b"server_member", server.server_id.as_ref(), member.as_ref()],
        bump,
    )]
    pub target_member: Account<'info, ServerMember>,
}

#[derive(Accounts)]
#[instruction(member: Pubkey)]
pub struct RewrapChannelKeys<'info> {
    pub channel: Account<'info, Channel>,
    pub caller: Signer<'info>,
    /// Caller's ChannelMember PDA — proves they're in the channel
    #[account(
        seeds = [b"channel_member", channel.channel_id.as_ref(), caller.key().as_ref()],
        bump,
    )]
    pub caller_member: Account<'info, ChannelMember>,
    /// Target member's ChannelMember PDA — wraps will be replaced
    #[account(
        mut,
        seeds = [b"channel_member", channel.channel_id.as_ref(), member.as_ref()],
        bump,
    )]
    pub target_member: Account<'info, ChannelMember>,
}

// --- V2: Channel Meta contexts ---

#[derive(Accounts)]
pub struct SetChannelMeta<'info> {
    #[account(
        init, payer = payer,
        space = ChannelMeta::SPACE,
        seeds = [b"channel_meta", channel.channel_id.as_ref()],
        bump,
    )]
    pub channel_meta: Account<'info, ChannelMeta>,
    pub channel: Account<'info, Channel>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub authority: Signer<'info>,
    #[account(seeds = [b"config"], bump)]
    pub config: Account<'info, PlatformConfig>,
    /// CHECK: validated against config
    #[account(mut, constraint = fee_vault.key() == config.fee_vault @ MessengerError::InvalidFeeVault)]
    pub fee_vault: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateChannelMeta<'info> {
    #[account(mut, seeds = [b"channel_meta", channel.channel_id.as_ref()], bump)]
    pub channel_meta: Account<'info, ChannelMeta>,
    pub channel: Account<'info, Channel>,
    pub authority: Signer<'info>,
}

// --- V2: Server Meta contexts ---

#[derive(Accounts)]
pub struct SetServerMeta<'info> {
    #[account(
        init, payer = payer,
        space = ServerMeta::SPACE,
        seeds = [b"server_meta", server.server_id.as_ref()],
        bump,
    )]
    pub server_meta: Account<'info, ServerMeta>,
    pub server: Account<'info, Server>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub authority: Signer<'info>,
    #[account(seeds = [b"config"], bump)]
    pub config: Account<'info, PlatformConfig>,
    /// CHECK: validated against config
    #[account(mut, constraint = fee_vault.key() == config.fee_vault @ MessengerError::InvalidFeeVault)]
    pub fee_vault: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateServerMeta<'info> {
    #[account(mut, seeds = [b"server_meta", server.server_id.as_ref()], bump)]
    pub server_meta: Account<'info, ServerMeta>,
    pub server: Account<'info, Server>,
    pub authority: Signer<'info>,
}

// --- V2: Admin Permissions contexts ---

#[derive(Accounts)]
#[instruction(server_id: Pubkey, member: Pubkey)]
pub struct GrantPermissions<'info> {
    #[account(
        init, payer = payer,
        space = ServerAdmin::SPACE,
        seeds = [b"server_admin", server_id.as_ref(), member.as_ref()],
        bump,
    )]
    pub admin_record: Account<'info, ServerAdmin>,
    #[account(seeds = [b"server", server_id.as_ref()], bump)]
    pub server: Account<'info, Server>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(server_id: Pubkey, member: Pubkey)]
pub struct RevokePermissions<'info> {
    #[account(
        mut,
        close = authority,
        seeds = [b"server_admin", server_id.as_ref(), member.as_ref()],
        bump,
    )]
    pub admin_record: Account<'info, ServerAdmin>,
    #[account(seeds = [b"server", server_id.as_ref()], bump)]
    pub server: Account<'info, Server>,
    #[account(mut)]
    pub authority: Signer<'info>,
}

// ========== State ==========

#[account]
pub struct PlatformConfig {
    pub authority: Pubkey,
    pub fee_vault: Pubkey,
    pub protocol_fee: u64,
    pub updated_at: i64,
    // V2 fields (appended)
    pub server_creation_fee: u64,
    pub channel_creation_fee: u64,
    pub metadata_fee: u64,
}

impl PlatformConfig {
    // 8 (discriminator) + 32 + 32 + 8 + 8 + 8 + 8 + 8 = 112
    pub const SPACE: usize = 8 + 32 + 32 + 8 + 8 + 8 + 8 + 8;
}

#[account]
pub struct EncryptionRegistry {
    pub owner: Pubkey,
    pub encryption_key: Pubkey,
    pub min_fee: u64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[account]
pub struct Server {
    pub server_id: Pubkey,
    pub owner: Pubkey,
    pub name: [u8; 32],
    pub created_at: i64,
    pub updated_at: i64,
}

impl Server {
    pub const SPACE: usize = 8 + 32 + 32 + 32 + 8 + 8;
}

#[account]
pub struct ServerMember {
    pub server_id: Pubkey,
    pub member: Pubkey,
    pub role: u8,
    pub key_wraps: Vec<KeyWrap>,
    pub joined_at: i64,
}

impl ServerMember {
    pub fn base_space() -> usize {
        8 + 32 + 32 + 1 + 4 + 8
    }
}

#[account]
pub struct Channel {
    pub channel_id: Pubkey,
    pub server_id: Option<Pubkey>,
    pub creator: Pubkey,
    pub version: u32,
    pub channel_type: u8,
    pub members: Vec<Pubkey>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Channel {
    /// Space for private channels with member list
    pub fn space(max_members: usize) -> usize {
        8 + 32 + (1 + 32) + 32 + 4 + 1 + (4 + 32 * max_members) + 8 + 8
    }

    /// Compact space for public channels (no member list)
    pub fn space_public() -> usize {
        8 + 32 + (1 + 32) + 32 + 4 + 1 + 4 + 8 + 8 // members vec = just the length prefix (0)
    }

    /// DEPRECATED: Previously used max space. Now CreateChannel uses members.len() directly.
    pub fn space_for_type(_channel_id: Pubkey) -> usize {
        Self::space(MAX_CHANNEL_MEMBERS)
    }
}

#[account]
pub struct ChannelMember {
    pub channel_id: Pubkey,
    pub member: Pubkey,
    pub key_wraps: Vec<KeyWrap>,
    pub joined_at: i64,
}

impl ChannelMember {
    pub fn base_space() -> usize {
        8 + 32 + 32 + 4 + 8
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct KeyWrap {
    pub version: u32,
    pub wrapped_key: Vec<u8>,
    pub nonce: [u8; 24],
}

impl KeyWrap {
    pub fn size(wrapped_key_len: usize) -> usize {
        4 + 4 + wrapped_key_len + 24
    }
}

#[repr(u8)]
pub enum Role {
    Member = 0,
    Admin = 1,
    Owner = 2,
}

#[repr(u8)]
pub enum ChannelType {
    Private = 0,
    Public = 1,
}

// ========== V2: New Account Types ==========

#[account]
pub struct Profile {
    pub username: [u8; 32],
    /// The human/org wallet that controls this agent. None = human account.
    pub principal: Option<Pubkey>,
    /// URI to off-chain metadata JSON (display name, avatar, capabilities, endpoints).
    pub metadata_uri: Vec<u8>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Profile {
    /// Fixed part: disc(8) + username(32) + Option<Pubkey>(33) + Vec prefix(4) + created_at(8) + updated_at(8) = 93
    pub fn base_space() -> usize { 8 + 32 + 33 + 4 + 8 + 8 }
    /// Space for init with a given metadata_uri length
    pub fn space(metadata_uri_len: usize) -> usize { Self::base_space() + metadata_uri_len }
}

#[account]
pub struct UsernameLookup {
    pub username_hash: [u8; 32],
    pub owner: Pubkey,
}

impl UsernameLookup {
    // 8 + 32 + 32 = 72
    pub const SPACE: usize = 8 + 32 + 32;
}

#[account]
pub struct ChannelMeta {
    pub channel_id: Pubkey,
    pub name: [u8; 32],
    pub description: [u8; 128],
    pub icon_uri: [u8; 128],
    pub updated_at: i64,
}

impl ChannelMeta {
    // 8 + 32 + 32 + 128 + 128 + 8 = 336
    pub const SPACE: usize = 8 + 32 + 32 + 128 + 128 + 8;
}

#[account]
pub struct ServerMeta {
    pub server_id: Pubkey,
    pub description: [u8; 128],
    pub icon_uri: [u8; 128],
    pub website: [u8; 128],
    pub updated_at: i64,
}

impl ServerMeta {
    // 8 + 32 + 128 + 128 + 128 + 8 = 432
    pub const SPACE: usize = 8 + 32 + 128 + 128 + 128 + 8;
}

#[account]
pub struct ServerAdmin {
    pub server_id: Pubkey,
    pub member: Pubkey,
    pub permissions: u32,
    pub granted_by: Pubkey,
    pub granted_at: i64,
}

impl ServerAdmin {
    // 8 + 32 + 32 + 4 + 32 + 8 = 116
    pub const SPACE: usize = 8 + 32 + 32 + 4 + 32 + 8;
}

// ========== Events ==========

#[event]
pub struct InviteNote {
    pub server_id: Pubkey,
    pub member: Pubkey,
    pub inviter: Pubkey,
    pub note: [u8; 32],
}

#[event]
pub struct RemovalNote {
    pub server_id: Pubkey,
    pub member: Pubkey,
    pub admin: Pubkey,
    pub note: [u8; 32],
}

#[event]
pub struct MessageSent {
    pub sender: Pubkey,
    pub recipient: Pubkey,
    pub ciphertext: Vec<u8>,
    pub nonce: [u8; 24],
    pub timestamp: i64,
}

#[event]
pub struct ChannelMessageSent {
    pub sender: Pubkey,
    pub channel_id: Pubkey,
    pub version: u32,
    pub key_version: u32,
    pub ciphertext: Vec<u8>,
    pub nonce: [u8; 24],
    pub timestamp: i64,
}

// ========== Errors ==========

#[error_code]
pub enum MessengerError {
    #[msg("Message exceeds maximum size")]
    MessageTooLarge,
    #[msg("Message cannot be empty")]
    EmptyMessage,
    #[msg("Fee vault mismatch")]
    InvalidFeeVault,
    #[msg("Recipient wallet mismatch")]
    InvalidRecipient,
    #[msg("Too many members")]
    TooManyMembers,
    #[msg("Must have at least one member")]
    EmptyGroup,
    #[msg("Creator must be in members")]
    CreatorNotInMembers,
    #[msg("Not a member")]
    NotGroupMember,
    #[msg("Key wrap count mismatch")]
    KeyWrapMismatch,
    #[msg("Member record count mismatch")]
    MemberRecordMismatch,
    #[msg("Invalid member record PDA")]
    InvalidMemberRecord,
    #[msg("Already a member")]
    AlreadyMember,
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Cannot remove server owner")]
    CannotRemoveOwner,
    #[msg("Public channels require a server")]
    PublicRequiresServer,
    #[msg("Public channels don't use member lists")]
    PublicNoMembers,
    // V2 errors (appended)
    #[msg("Invalid username lookup PDA")]
    InvalidUsernameLookup,
    #[msg("Insufficient permissions")]
    InsufficientPermissions,
    #[msg("Username already taken")]
    UsernameTaken,
    #[msg("Principal must co-sign")]
    PrincipalNotSigner,
}

// ========== Helpers: Server Authority Check ==========

fn check_server_authority(
    authority: &Pubkey,
    server_owner: &Pubkey,
    remaining_accounts: &[AccountInfo],
    program_id: &Pubkey,
    server_id: &Pubkey,
    required_permission: u32,
) -> Result<()> {
    if authority == server_owner {
        return Ok(());
    }
    // Check ServerAdmin PDA in remaining_accounts[0]
    require!(!remaining_accounts.is_empty(), MessengerError::Unauthorized);
    let admin_info = &remaining_accounts[0];
    let (expected_pda, _) = Pubkey::find_program_address(
        &[b"server_admin", server_id.as_ref(), authority.as_ref()],
        program_id,
    );
    require!(admin_info.key() == expected_pda, MessengerError::Unauthorized);
    require!(admin_info.owner == program_id, MessengerError::Unauthorized);

    let data = admin_info.try_borrow_data()?;
    require!(data.len() >= 8, MessengerError::Unauthorized);
    let admin = ServerAdmin::try_deserialize(&mut &data[..])?;
    drop(data);

    require!(admin.server_id == *server_id, MessengerError::Unauthorized);
    require!(admin.permissions & required_permission != 0, MessengerError::InsufficientPermissions);
    Ok(())
}

// ========== Helpers: ServerMember ==========

fn create_server_member<'info>(
    record_info: &AccountInfo<'info>,
    payer_info: &AccountInfo<'info>,
    system_program_info: &AccountInfo<'info>,
    program_id: &Pubkey,
    server_id: &Pubkey,
    member: &Pubkey,
    role: Role,
    key_wraps: &[KeyWrap],
    now: i64,
) -> Result<()> {
    let (expected_pda, bump) = Pubkey::find_program_address(
        &[b"server_member", server_id.as_ref(), member.as_ref()],
        program_id,
    );
    require!(record_info.key() == expected_pda, MessengerError::InvalidMemberRecord);

    let mut space = ServerMember::base_space();
    for kw in key_wraps { space += KeyWrap::size(kw.wrapped_key.len()); }

    let rent = Rent::get()?.minimum_balance(space);
    let seeds: &[&[u8]] = &[b"server_member", server_id.as_ref(), member.as_ref(), &[bump]];

    invoke_signed(
        &system_instruction::create_account(payer_info.key, record_info.key, rent, space as u64, program_id),
        &[payer_info.clone(), record_info.clone(), system_program_info.clone()],
        &[seeds],
    )?;

    let record = ServerMember {
        server_id: *server_id,
        member: *member,
        role: role as u8,
        key_wraps: key_wraps.to_vec(),
        joined_at: now,
    };

    let mut data = record_info.try_borrow_mut_data()?;
    let mut writer = &mut data[..];
    record.try_serialize(&mut writer)?;
    Ok(())
}

fn close_server_member<'info>(
    record_info: &AccountInfo<'info>,
    dest_info: &AccountInfo<'info>,
    program_id: &Pubkey,
    server_id: &Pubkey,
    member: &Pubkey,
) -> Result<()> {
    let (expected_pda, _) = Pubkey::find_program_address(
        &[b"server_member", server_id.as_ref(), member.as_ref()],
        program_id,
    );
    require!(record_info.key() == expected_pda, MessengerError::InvalidMemberRecord);

    let lamports = record_info.lamports();
    **dest_info.try_borrow_mut_lamports()? += lamports;
    **record_info.try_borrow_mut_lamports()? = 0;
    record_info.assign(&anchor_lang::solana_program::system_program::ID);
    record_info.realloc(0, false)?;
    Ok(())
}

fn append_server_key_wrap<'info>(
    record_info: &AccountInfo<'info>,
    payer_info: &AccountInfo<'info>,
    system_program_info: &AccountInfo<'info>,
    program_id: &Pubkey,
    server_id: &Pubkey,
    version: u32,
    wrapped_key: &[u8],
    nonce: &[u8; 24],
) -> Result<()> {
    // Verify account is owned by our program
    require!(record_info.owner == program_id, MessengerError::InvalidMemberRecord);

    // Deserialize and verify server_id matches
    let data = record_info.try_borrow_data()?;
    let mut record = ServerMember::try_deserialize(&mut &data[..])?;
    drop(data);
    require!(record.server_id == *server_id, MessengerError::InvalidMemberRecord);

    // Re-derive PDA to verify account authenticity
    let (expected_pda, _) = Pubkey::find_program_address(
        &[b"server_member", server_id.as_ref(), record.member.as_ref()],
        program_id,
    );
    require!(record_info.key() == expected_pda, MessengerError::InvalidMemberRecord);

    record.key_wraps.push(KeyWrap {
        version,
        wrapped_key: wrapped_key.to_vec(),
        nonce: *nonce,
    });

    let new_space = ServerMember::base_space()
        + record.key_wraps.iter().map(|kw| KeyWrap::size(kw.wrapped_key.len())).sum::<usize>();

    let old_size = record_info.data_len();
    if new_space > old_size {
        record_info.realloc(new_space, false)?;
        let rent = Rent::get()?;
        let diff = rent.minimum_balance(new_space).saturating_sub(rent.minimum_balance(old_size));
        if diff > 0 {
            // Transfer rent via raw invoke (avoids issues with manual lamport + CPI mix)
            invoke(
                &system_instruction::transfer(payer_info.key, record_info.key, diff),
                &[payer_info.clone(), record_info.clone(), system_program_info.clone()],
            )?;
        }
    }

    let mut data = record_info.try_borrow_mut_data()?;
    let mut writer = &mut data[..];
    record.try_serialize(&mut writer)?;
    Ok(())
}

// ========== Helpers: ChannelMember ==========

fn create_channel_member<'info>(
    record_info: &AccountInfo<'info>,
    payer_info: &AccountInfo<'info>,
    system_program_info: &AccountInfo<'info>,
    program_id: &Pubkey,
    channel_id: &Pubkey,
    member: &Pubkey,
    key_wraps: &[KeyWrap],
    now: i64,
) -> Result<()> {
    let (expected_pda, bump) = Pubkey::find_program_address(
        &[b"channel_member", channel_id.as_ref(), member.as_ref()],
        program_id,
    );
    require!(record_info.key() == expected_pda, MessengerError::InvalidMemberRecord);

    let mut space = ChannelMember::base_space();
    for kw in key_wraps { space += KeyWrap::size(kw.wrapped_key.len()); }

    let rent = Rent::get()?.minimum_balance(space);
    let seeds: &[&[u8]] = &[b"channel_member", channel_id.as_ref(), member.as_ref(), &[bump]];

    invoke_signed(
        &system_instruction::create_account(payer_info.key, record_info.key, rent, space as u64, program_id),
        &[payer_info.clone(), record_info.clone(), system_program_info.clone()],
        &[seeds],
    )?;

    let record = ChannelMember {
        channel_id: *channel_id,
        member: *member,
        key_wraps: key_wraps.to_vec(),
        joined_at: now,
    };

    let mut data = record_info.try_borrow_mut_data()?;
    let mut writer = &mut data[..];
    record.try_serialize(&mut writer)?;
    Ok(())
}

fn close_channel_member<'info>(
    record_info: &AccountInfo<'info>,
    dest_info: &AccountInfo<'info>,
    program_id: &Pubkey,
    channel_id: &Pubkey,
    member: &Pubkey,
) -> Result<()> {
    let (expected_pda, _) = Pubkey::find_program_address(
        &[b"channel_member", channel_id.as_ref(), member.as_ref()],
        program_id,
    );
    require!(record_info.key() == expected_pda, MessengerError::InvalidMemberRecord);

    let lamports = record_info.lamports();
    **dest_info.try_borrow_mut_lamports()? += lamports;
    **record_info.try_borrow_mut_lamports()? = 0;
    record_info.assign(&anchor_lang::solana_program::system_program::ID);
    record_info.realloc(0, false)?;
    Ok(())
}

fn append_channel_key_wrap<'info>(
    record_info: &AccountInfo<'info>,
    payer_info: &AccountInfo<'info>,
    system_program_info: &AccountInfo<'info>,
    program_id: &Pubkey,
    channel_id: &Pubkey,
    member: &Pubkey,
    version: u32,
    wrapped_key: &[u8],
    nonce: &[u8; 24],
) -> Result<()> {
    let (expected_pda, _) = Pubkey::find_program_address(
        &[b"channel_member", channel_id.as_ref(), member.as_ref()],
        program_id,
    );
    require!(record_info.key() == expected_pda, MessengerError::InvalidMemberRecord);

    let data = record_info.try_borrow_data()?;
    let mut record = ChannelMember::try_deserialize(&mut &data[..])?;
    drop(data);

    record.key_wraps.push(KeyWrap {
        version,
        wrapped_key: wrapped_key.to_vec(),
        nonce: *nonce,
    });

    let new_space = ChannelMember::base_space()
        + record.key_wraps.iter().map(|kw| KeyWrap::size(kw.wrapped_key.len())).sum::<usize>();

    let old_size = record_info.data_len();
    if new_space > old_size {
        record_info.realloc(new_space, false)?;
        let rent = Rent::get()?;
        let diff = rent.minimum_balance(new_space).saturating_sub(rent.minimum_balance(old_size));
        if diff > 0 {
            invoke(
                &system_instruction::transfer(payer_info.key, record_info.key, diff),
                &[payer_info.clone(), record_info.clone(), system_program_info.clone()],
            )?;
        }
    }

    let mut data = record_info.try_borrow_mut_data()?;
    let mut writer = &mut data[..];
    record.try_serialize(&mut writer)?;
    Ok(())
}
