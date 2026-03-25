import * as anchor from '@coral-xyz/anchor';
import * as fs from 'fs';
import idl from '../src/idl/messaging-sh.json';

const HELIUS_API_KEY = process.env.HELIUS_API_KEY!;
const RPC_URL = `https://devnet.helius-rpc.com/?api-key=${HELIUS_API_KEY}`;
const PROGRAM_ID = 'msg1HUokizeZS27dAb4fRZzBeBCnFJ3aYZKuZNhd1Pb';

(async () => {
  const keypairBytes = new Uint8Array(JSON.parse(fs.readFileSync('/Users/sallysaber/.config/solana/id.json', 'utf-8')));
  const keypair = anchor.web3.Keypair.fromSecretKey(keypairBytes);
  const wallet = new anchor.Wallet(keypair);
  const connection = new anchor.web3.Connection(RPC_URL, 'confirmed');
  const provider = new anchor.AnchorProvider(connection, wallet, { commitment: 'confirmed' });

  const program = new anchor.Program(idl as any, provider);
  
  const [configPda] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from('config')],
    new anchor.web3.PublicKey(PROGRAM_ID),
  );
  console.log('Config PDA:', configPda.toString());
  
  // Check current size
  const info = await connection.getAccountInfo(configPda);
  console.log('Current size:', info?.data.length, 'bytes');
  
  // Call upgrade_config
  const tx = await program.methods
    .upgradeConfig()
    .accountsPartial({
      config: configPda,
      payer: keypair.publicKey,
      authority: keypair.publicKey,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .rpc();
  
  console.log('upgrade_config tx:', tx);
  
  // Verify
  const config = await program.account.platformConfig.fetch(configPda);
  console.log('Config after upgrade:', {
    authority: config.authority.toString(),
    feeVault: config.feeVault.toString(),
    protocolFee: config.protocolFee.toString(),
    serverCreationFee: config.serverCreationFee.toString(),
    channelCreationFee: config.channelCreationFee.toString(),
    metadataFee: config.metadataFee.toString(),
  });
})();
