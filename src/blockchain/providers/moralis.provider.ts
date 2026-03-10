import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Moralis from 'nest-moralis';

interface MoralisSdk {
  EvmApi: {
    token: { getWalletTokenBalances: (opts: { address: string; chain: string }) => Promise<{ result: unknown[] }> };
    nft: { getWalletNFTs: (opts: { address: string; chain: string }) => Promise<{ result: unknown[] }> };
  };
  SolApi: {
    account: {
      getSPL: (opts: { address: string; network: string }) => Promise<{ result?: unknown[]; raw?: unknown[] } | { toJSON: () => { result?: unknown[] } }>;
      getNFTs: (opts: { address: string; network: string }) => Promise<{ result?: unknown[] } | { toJSON: () => { result?: unknown[] } }>;
    };
  };
  start: (config: { apiKey: string }) => Promise<void>;
}

const EVM_CHAIN_IDS: Record<string, string> = {
  ethereum: '0x1',
  bnb: '0x38',
  polygon: '0x89',
};

@Injectable()
export class MoralisProvider implements OnModuleInit {
  private readonly logger = new Logger(MoralisProvider.name);

  evmChainId: string;

  readonly sdk: MoralisSdk = Moralis as unknown as MoralisSdk;

  private initialized = false;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit() {
    const apiKey = this.configService.get<string>('MORALIS_API_KEY', '');
    const network = this.configService.get<string>('NETWORK', 'ethereum');

    this.evmChainId = EVM_CHAIN_IDS[network] || '';

    await Moralis.start({ apiKey });
    if (!apiKey) {
      this.logger.warn(
        'Moralis Provider: MORALIS_API_KEY is not set — token/NFT endpoints will not work. ' +
        'Get a free key at https://admin.moralis.io',
      );
      return;
    }

    this.initialized = true;
    this.logger.log(`Moralis Provider initialized (network: ${network})`);
  }

  isAvailable(): boolean {
    return this.initialized;
  }
}
