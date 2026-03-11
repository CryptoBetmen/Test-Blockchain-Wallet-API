import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { WalletService } from '@/wallet/wallet.service';
import { RedisService } from '@/redis/redis.service';
import { EvmProvider } from '@/blockchain/providers/evm.provider';
import { SolanaProvider } from '@/blockchain/providers/solana.provider';
import { Web3Provider } from '@/blockchain/providers/web3.provider';
import { TonProvider } from '@/blockchain/providers/ton.provider';
import { MoralisProvider } from '@/blockchain/providers/moralis.provider';
import { MetaplexProvider } from '@/blockchain/providers/metaplex.provider';
import { WatchWalletDto } from '@/wallet/dto/watch-wallet.dto';

const SOLANA_EXAMPLE_ADDRESS = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';

describe('WalletService', () => {
  let service: WalletService;
  let redis: { get: jest.Mock; set: jest.Mock; hset: jest.Mock; hgetall: jest.Mock };
  let configService: { get: jest.Mock };
  let solProvider: { connection: { getBalance: jest.Mock } | null; decimals: number; symbol: string };
  let evmProvider: { provider: unknown; config?: { decimals: number; symbol: string } };
  let tonProvider: { client: unknown };
  let events: { emit: jest.Mock };

  beforeEach(async () => {
    redis = {
      get: jest.fn(),
      set: jest.fn(),
      hset: jest.fn(),
      hgetall: jest.fn(),
    };
    configService = {
      get: jest.fn((key: string, defaultValue?: string) => (key === 'NETWORK' ? 'solana' : defaultValue)),
    };
    solProvider = {
      connection: {
        getBalance: jest.fn().mockResolvedValue(1_500_000_000),
      },
      decimals: 9,
      symbol: 'SOL',
    };
    evmProvider = { provider: undefined, config: undefined };
    tonProvider = { client: undefined };
    events = { emit: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalletService,
        {
          provide: RedisService,
          useValue: redis,
        },
        {
          provide: ConfigService,
          useValue: configService,
        },
        {
          provide: EventEmitter2,
          useValue: events,
        },
        {
          provide: EvmProvider,
          useValue: evmProvider,
        },
        {
          provide: SolanaProvider,
          useValue: solProvider,
        },
        {
          provide: Web3Provider,
          useValue: {},
        },
        {
          provide: TonProvider,
          useValue: tonProvider,
        },
        {
          provide: MoralisProvider,
          useValue: { isAvailable: jest.fn().mockReturnValue(false) },
        },
        {
          provide: MetaplexProvider,
          useValue: { sdk: undefined },
        },
      ],
    }).compile();

    service = module.get<WalletService>(WalletService);
  });

  describe('getBalance', () => {
    const address = SOLANA_EXAMPLE_ADDRESS;

    it('returns cached balance when cache hit', async () => {
      const cached: Record<string, unknown> = {
        address,
        balance: '1.500000',
        symbol: 'SOL',
        network: 'solana',
        cached: false,
      };
      redis.get.mockResolvedValue(JSON.stringify(cached));

      const result = await service.getBalance(address);

      expect(redis.get).toHaveBeenCalledWith(`balance:${address}`);
      expect(result).toMatchObject({
        address,
        balance: '1.500000',
        symbol: 'SOL',
        network: 'solana',
        cached: true,
      });
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('fetches from chain and caches when cache miss', async () => {
      redis.get.mockResolvedValue(null);

      const result = await service.getBalance(address);

      expect(redis.get).toHaveBeenCalledWith(`balance:${address}`);
      expect(solProvider.connection?.getBalance).toHaveBeenCalled();
      expect(redis.set).toHaveBeenCalledWith(
        `balance:${address}`,
        expect.stringContaining('"balance":"1.500000"'),
        30,
      );
      expect(result).toMatchObject({
        address,
        balance: '1.500000',
        symbol: 'SOL',
        network: 'solana',
        cached: false,
      });
    });
  });

  describe('watchWallet', () => {
    it('saves wallet to watchlist and returns success', async () => {
      const dto: WatchWalletDto = {
        address: SOLANA_EXAMPLE_ADDRESS,
        label: 'Test Wallet',
      };

      const result = await service.watchWallet(dto);

      expect(redis.hset).toHaveBeenCalledWith(
        'watchlist',
        dto.address,
        expect.any(String),
      );
      const stored = JSON.parse(redis.hset.mock.calls[0][2]);
      expect(stored).toMatchObject({
        address: dto.address,
        label: dto.label,
      });
      expect(stored.addedAt).toBeDefined();
      expect(typeof stored.addedAt).toBe('number');
      expect(result).toEqual({ success: true, address: dto.address });
    });

    it('saves wallet without label when label omitted', async () => {
      const dto: WatchWalletDto = {
        address: SOLANA_EXAMPLE_ADDRESS,
      };

      const result = await service.watchWallet(dto);

      expect(redis.hset).toHaveBeenCalledWith('watchlist', dto.address, expect.any(String));
      const stored = JSON.parse(redis.hset.mock.calls[0][2]);
      expect(stored.address).toBe(dto.address);
      expect(stored.label).toBeUndefined();
      expect(result).toEqual({ success: true, address: dto.address });
    });
  });
});
