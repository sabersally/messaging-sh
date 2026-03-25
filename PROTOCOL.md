# messaging.sh Protocol Spec

## Overview

On-chain encrypted messaging protocol on Solana. Supports DMs, group DMs, and server-based channels (public + private). No backend required for core functionality.

## Account Hierarchy

```
Protocol
├── PlatformConfig (singleton)
├── EncryptionRegistry (per user)
├── Server
│   ├── ServerMember (per user per server)
│   ├── Channel (public) — uses server key
│   └── Channel (private) — own key
│       └── ChannelMember (per user per private channel)
└── Standalone Channel (group DMs, no server)
    └── ChannelMember (per user)
```

## Accounts

### PlatformConfig
```
PDA: ["config"]
{
    authority: Pubkey,
    fee_vault: Pubkey,
    protocol_fee: u64,
    updated_at: i64,
}
```

### EncryptionRegistry
```
PDA: ["messenger", owner]
{
    owner: Pubkey,
    encryption_key: Pubkey,
    min_fee: u64,
    created_at: i64,
    updated_at: i64,
}
```

### Server
```
PDA: ["server", server_id]
{
    server_id: Pubkey,        // random keypair pubkey
    owner: Pubkey,            // server owner wallet
    name: [u8; 32],           // server name (utf8, zero-padded)
    created_at: i64,
    updated_at: i64,
}
```

### ServerMember
```
PDA: ["server_member", server_id, wallet]
{
    server_id: Pubkey,
    member: Pubkey,
    role: u8,                 // 0=member, 1=admin, 2=owner
    key_wraps: Vec<KeyWrap>,  // server key versions (for public channels)
    joined_at: i64,
}
```

### Channel (Group)
```
PDA: ["channel", channel_id, version_bytes]
{
    channel_id: Pubkey,       // random keypair pubkey
    server_id: Option<Pubkey>,// None = standalone (group DM)
    creator: Pubkey,
    version: u32,             // increments on member removal (key rotation)
    channel_type: u8,         // 0=private, 1=public (server-only)
    members: Vec<Pubkey>,     // current members (standalone + private)
    created_at: i64,
    updated_at: i64,
}
```

### ChannelMember
For standalone channels and server private channels only. Not needed for public channels.
```
PDA: ["channel_member", channel_id, wallet]
{
    channel_id: Pubkey,
    member: Pubkey,
    key_wraps: Vec<KeyWrap>,  // channel key versions
    joined_at: i64,
}
```

### KeyWrap (shared struct)
```
{
    version: u32,
    wrapped_key: Vec<u8>,     // ~48 bytes (NaCl box of 32-byte symmetric key)
    nonce: [u8; 24],
}
```

## Encryption Model

### Key Hierarchy
```
User encryption keypair (B) — local, never on-chain
  └── unwraps → Server key (for public channels)
  └── unwraps → Channel key (for private/standalone channels)
      └── encrypts/decrypts → Messages
```

### DMs
- Sender encrypts with NaCl box (sender privkey B + recipient pubkey B)
- Per-message encryption, no shared key needed

### Public Server Channels
- One shared **server key** per server version
- Wrapped per-member in ServerMember account
- All public channels in a server use the same key
- Key rotates when a member is removed from the server

### Private Channels (server or standalone)
- One shared **channel key** per channel version
- Wrapped per-member in ChannelMember account
- Key rotates when a member is removed from the channel

### Key Rotation
- **Only on member removal** (not addition)
- New members get all historical key versions (slack-style full history)
- Removed members cannot decrypt future messages

## Instructions

### Platform
| Instruction | Description | Payer |
|---|---|---|
| `initialize_config` | Create platform config | payer |
| `update_config` | Update fee vault / protocol fee | — (authority only) |

### Identity
| Instruction | Description | Payer |
|---|---|---|
| `register` | Register encryption key | payer |
| `update_encryption_key` | Update encryption key | — |
| `set_min_fee` | Set minimum DM fee | — |
| `deregister` | Close registry, reclaim rent | — |

### DMs
| Instruction | Description | Payer |
|---|---|---|
| `send_message` | Send encrypted DM | payer (fees + protocol fee) |

### Servers
| Instruction | Description | Payer |
|---|---|---|
| `create_server` | Create server + owner ServerMember | payer |
| `join_server` | Create ServerMember, wrap server key | payer |
| `leave_server` | Close own ServerMember | — |
| `remove_server_member` | Remove member, rotate server key | payer |
| `update_server` | Update server name | — (owner/admin) |
| `close_server` | Close server + all ServerMembers | — (owner) |

### Channels
| Instruction | Description | Payer |
|---|---|---|
| `create_channel` | Create channel (standalone or in server) | payer |
| `send_channel_message` | Send encrypted message | payer (protocol fee) |
| `add_channel_members` | Add members to private/standalone channel | payer |
| `remove_channel_members` | Remove members, rotate channel key | payer |
| `close_channel` | Close channel + ChannelMembers | — (creator/admin) |

## Events

### MessageSent (DM)
```
{ sender, recipient, ciphertext, nonce, timestamp }
```

### ChannelMessageSent
```
{ sender, channel_id, version, ciphertext, nonce, timestamp }
```

## Message Flow

### DM
1. Sender looks up recipient's EncryptionRegistry
2. Encrypts with NaCl box
3. Calls `send_message` → emits MessageSent event

### Public Server Channel
1. Sender reads own ServerMember → unwraps server key
2. Encrypts message with server key
3. Calls `send_channel_message` → emits ChannelMessageSent

### Private/Standalone Channel
1. Sender reads own ChannelMember → unwraps channel key
2. Encrypts message with channel key
3. Calls `send_channel_message` → emits ChannelMessageSent

## Discovery

### Find my servers
- Scan for ServerMember PDAs where member = my wallet

### Find server channels
- Scan for Channel accounts where server_id = server

### Find my standalone channels (group DMs)
- Scan for ChannelMember PDAs where member = my wallet

### Read messages
- Scan ChannelMessageSent events by channel_id
- Use version field to select correct key from key_wraps

## DMs

### Protocol DMs
- `send_message` — wallet-to-wallet, permanent, no one can revoke
- Independent of servers. Removing someone from a server does not affect protocol DMs.

### Server DMs
- A 2-person private channel inside a server
- Admin removes user from server → key rotates, user loses access to future messages
- No extra instruction needed — it's just a private channel with 2 members
- UI shows these inside the server sidebar, separate from protocol DMs

### Security Model
- E2E encrypted, messages stored on-chain permanently (immutable ledger)
- Removal = forward secrecy only (can't decrypt future messages)
- Past messages remain decryptable by anyone who had the key
- For corporate key revocation: use managed key custody (Privy/Turnkey) at the product layer
- The protocol provides encryption primitives; the product decides key custody

## Limits
- Server name: 32 bytes
- Message: 900 bytes ciphertext
- Members per channel: 256 (can increase)
- Key wraps per member: unlimited (grows with removals)
- Servers: unlimited (2^256 possible IDs)
- Channels per server: unlimited

## Rent Costs (approximate at ~0.00089 SOL/byte)
- Server: ~0.002 SOL
- ServerMember: ~0.003 SOL + ~0.0006 per key rotation
- Channel: ~0.003 SOL + 0.00003 per member in members list
- ChannelMember: ~0.003 SOL + ~0.0006 per key rotation
- All rent is reclaimable on close
