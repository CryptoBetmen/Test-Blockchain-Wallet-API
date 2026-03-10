import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EvmProvider } from '@/blockchain/providers/evm.provider';
import { SolanaProvider } from '@/blockchain/providers/solana.provider';
import { Web3Provider } from '@/blockchain/providers/web3.provider';
import { TonProvider } from '@/blockchain/providers/ton.provider';
import { MoralisProvider } from '@/blockchain/providers/moralis.provider';
import { MetaplexProvider } from '@/blockchain/providers/metaplex.provider';

@Module({
  imports: [ConfigModule],
  providers: [
    EvmProvider,
    SolanaProvider,
    Web3Provider,
    TonProvider,
    MoralisProvider,
    MetaplexProvider,
  ],
  exports: [
    EvmProvider,
    SolanaProvider,
    Web3Provider,
    TonProvider,
    MoralisProvider,
    MetaplexProvider,
  ],
})
export class BlockchainModule {}
