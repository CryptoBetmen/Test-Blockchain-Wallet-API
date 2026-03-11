import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RedisService } from '@/redis/redis.service';
import { EvmProvider } from '@/blockchain/providers/evm.provider';
import { SolanaProvider } from '@/blockchain/providers/solana.provider';
import { Web3Provider } from '@/blockchain/providers/web3.provider';
import { TonProvider } from '@/blockchain/providers/ton.provider';
import { MoralisProvider } from '@/blockchain/providers/moralis.provider';
import { MetaplexProvider } from '@/blockchain/providers/metaplex.provider';
import { WatchWalletDto } from '@/wallet/dto/watch-wallet.dto';
import {
  WalletBalance,
  Transaction,
  TransactionList,
  WatchedWalletWithBalance,
  BalanceAlert,
  TokenBalance,
  NftItem,
} from '@/blockchain/types/blockchain.types';
import {
  WALLET_BALANCE_CHANGED,
  WalletBalanceChangedEvent,
} from '@/wallet/events/wallet-balance-changed.event';
import { formatBalance, hasBalanceChanged } from '@/utils/decimal.utils';
import { PublicKey } from '@solana/web3.js';

const CACHE_KEYS = {
  balance: (address: string) => `balance:${address}`,
  transactions: (address: string, limit: number) => `txs:${address}:${limit}`,
  tokens: (address: string) => `tokens:${address}`,
  nfts: (address: string) => `nfts:${address}`,
  lastBalance: (address: string) => `last_balance:${address}`,
  watchlist: 'watchlist',
  alerts: 'wallet:alerts',
};

const CACHE_TTL = {
  balance: 30,      // seconds
  transactions: 60, // seconds
  tokens: 120,      // seconds
  nfts: 300,        // seconds
};

@Injectable()
export class WalletService {
  private readonly network: string;

  constructor(
    private readonly redis: RedisService,
    private readonly evm: EvmProvider,
    private readonly sol: SolanaProvider,
    private readonly web3: Web3Provider,
    private readonly ton: TonProvider,
    private readonly moralis: MoralisProvider,
    private readonly metaplex: MetaplexProvider,
    private readonly configService: ConfigService,
    private readonly events: EventEmitter2,
  ) {
    this.network = this.configService.get<string>('NETWORK', 'ethereum');
  }

  async getBalance(address: string): Promise<WalletBalance> {
    const key = CACHE_KEYS.balance(address);
    const cached = await this.redis.get(key);
    if (cached) {
      const parsed = JSON.parse(cached) as WalletBalance;
      return { ...parsed, cached: true };
    }
    const { balance, symbol } = await this.fetchBalanceFromChain(address);
    const result: WalletBalance = {
      address,
      balance,
      symbol,
      network: this.network,
      cached: false,
    };
    await this.redis.set(key, JSON.stringify(result), CACHE_TTL.balance);
    return result;
  }

  private async fetchBalanceFromChain(
    address: string,
  ): Promise<{ balance: string; symbol: string }> {
    if (this.evm.provider) {
      const raw = await this.evm.provider.getBalance(address);
      return {
        balance: formatBalance(raw, this.evm.config.decimals),
        symbol: this.evm.config.symbol,
      };
    }
    if (this.sol.connection) {
      const pk = new PublicKey(address);
      const raw = await this.sol.connection.getBalance(pk);
      return {
        balance: formatBalance(raw, this.sol.decimals),
        symbol: this.sol.symbol,
      };
    }
    if (this.ton.client) {
      const addr = this.ton.parseAddress(address);
      const raw = await this.ton.client.getBalance(addr);
      return {
        balance: formatBalance(raw, this.ton.decimals),
        symbol: this.ton.symbol,
      };
    }
    throw new Error(`Unsupported network: ${this.network}`);
  }

  async getTransactions(address: string, limit = 10): Promise<TransactionList> {
    const key = CACHE_KEYS.transactions(address, limit);
    const cached = await this.redis.get(key);
    if (cached) {
      const parsed = JSON.parse(cached) as TransactionList;
      return { ...parsed, cached: true };
    }
    const transactions = await this.fetchTransactionsFromChain(address, limit);
    const result: TransactionList = {
      address,
      transactions,
      network: this.network,
      cached: false,
    };
    await this.redis.set(key, JSON.stringify(result), CACHE_TTL.transactions);
    return result;
  }

  private async fetchTransactionsFromChain(
    address: string,
    limit: number,
  ): Promise<Transaction[]> {
    if (this.evm.provider && this.evm.config) {
      const url = new URL(this.evm.config.explorerApiUrl);
      url.searchParams.set('module', 'account');
      url.searchParams.set('action', 'txlist');
      url.searchParams.set('address', address);
      url.searchParams.set('sort', 'desc');
      url.searchParams.set('page', '1');
      url.searchParams.set('offset', String(limit));
      if (this.evm.explorerApiKey) {
        url.searchParams.set('apikey', this.evm.explorerApiKey);
      }
      const res = await fetch(url.toString());
      const data = (await res.json()) as {
        status: string;
        result: unknown;
      };
      const list = Array.isArray(data.result) ? data.result : [];
      const decimals = this.evm.config.decimals;
      return (list as Array<{
        hash: string;
        from: string;
        to: string;
        value: string;
        timeStamp: string;
        txreceipt_status?: string;
      }>).map((tx) => ({
        hash: tx.hash,
        from: tx.from ?? '',
        to: tx.to ?? '',
        value: formatBalance(tx.value ?? '0', decimals),
        timestamp: parseInt(tx.timeStamp ?? '0', 10),
        status: tx.txreceipt_status === '1' ? 'success' : 'failed',
      } satisfies Transaction));
    }
    if (this.sol.connection) {
      const pk = new PublicKey(address);
      const signatures = await this.sol.connection.getSignaturesForAddress(pk, {
        limit,
      });
      return signatures.map((sig) => ({
        hash: sig.signature,
        from: address,
        to: '',
        value: '0',
        timestamp: sig.blockTime ?? 0,
        status: sig.err ? ('failed' as const) : ('success' as const),
      } satisfies Transaction));
    }
    if (this.ton.client) {
      return [];
    }
    throw new Error(`Unsupported network: ${this.network}`);
  }

  async watchWallet(dto: WatchWalletDto): Promise<{ success: boolean; address: string }> {
    const entry = JSON.stringify({
      address: dto.address,
      label: dto.label,
      addedAt: Date.now(),
    });
    await this.redis.hset(CACHE_KEYS.watchlist, dto.address, entry);
    return { success: true, address: dto.address };
  }

  async getWatchedWallets(): Promise<WatchedWalletWithBalance[]> {
    const all = await this.redis.hgetall(CACHE_KEYS.watchlist);
    const entries = Object.values(all).map((v) => JSON.parse(v) as { address: string; label?: string; addedAt: number });
    const result: WatchedWalletWithBalance[] = [];
    for (const entry of entries) {
      let balanceResult: WalletBalance;
      try {
        balanceResult = await this.getBalance(entry.address);
      } catch {
        continue;
      }
      const prev = await this.redis.get(CACHE_KEYS.lastBalance(entry.address));
      const current = balanceResult.balance;
      const symbol = balanceResult.symbol;
      if (hasBalanceChanged(prev ?? '0', current)) {
        const payload: WalletBalanceChangedEvent = {
          address: entry.address,
          network: this.network,
          symbol,
          previousBalance: prev ?? '0',
          currentBalance: current,
          detectedAt: Date.now(),
        };
        this.events.emit(WALLET_BALANCE_CHANGED, payload);
      }
      await this.redis.set(CACHE_KEYS.lastBalance(entry.address), current);
      result.push({
        address: entry.address,
        label: entry.label,
        addedAt: entry.addedAt,
        balance: current,
        symbol,
      });
    }
    return result;
  }

  async getAlerts(): Promise<BalanceAlert[]> {
    const raw = await this.redis.lrange(CACHE_KEYS.alerts, 0, -1);
    return raw.map((item) => JSON.parse(item) as BalanceAlert);
  }

  async getTokenBalances(address: string): Promise<TokenBalance[]> {
    const key = CACHE_KEYS.tokens(address);
    const cached = await this.redis.get(key);
    if (cached) {
      return JSON.parse(cached) as TokenBalance[];
    }
    const result = await this.fetchTokenBalancesFromChain(address);
    await this.redis.set(key, JSON.stringify(result), CACHE_TTL.tokens);
    return result;
  }

  private async fetchTokenBalancesFromChain(address: string): Promise<TokenBalance[]> {
    if (this.network === 'solana' && this.moralis.isAvailable()) {
      const res = await this.moralis.sdk.SolApi.account.getSPL({
        address,
        network: 'mainnet',
      });
      const raw = 'toJSON' in res && typeof res.toJSON === 'function' ? (res.toJSON() as { result?: unknown[] }).result : (res as { result?: unknown[]; raw?: unknown[] }).result ?? (res as { raw?: unknown[] }).raw;
      const list = Array.isArray(raw) ? raw : [];
      return list.map((item: Record<string, unknown>) => {
        const mint = String(item.mint ?? item.token_address ?? '');
        const decimals = Number(item.decimals ?? 9);
        const amountRaw = item.amountRaw ?? item.amount ?? '0';
        const amount = typeof item.amount === 'string' ? item.amount : formatBalance(String(amountRaw), decimals);
        return {
          contractAddress: mint,
          name: String(item.name ?? ''),
          symbol: String(item.symbol ?? mint.slice(0, 8)),
          balance: amount,
          decimals,
          network: this.network,
        } satisfies TokenBalance;
      });
    }
    if (this.evm.provider && this.moralis.isAvailable()) {
      const res = await this.moralis.sdk.EvmApi.token.getWalletTokenBalances({
        address,
        chain: this.moralis.evmChainId,
      });
      const list = res.result ?? [];
      return list.map((item) => {
        const decimals = item.token?.decimals ?? 18;
        const contractAddress = item.token?.contractAddress;
        const addressStr = typeof contractAddress === 'string' ? contractAddress : String(contractAddress ?? '');
        return {
          contractAddress: addressStr.toLowerCase(),
          name: item.token?.name ?? '',
          symbol: item.token?.symbol ?? '',
          balance: formatBalance(item.value ?? '0', decimals),
          decimals,
          network: this.network,
        } satisfies TokenBalance;
      });
    }
    return [];
  }

  async getNfts(address: string): Promise<NftItem[]> {
    const key = CACHE_KEYS.nfts(address);
    const cached = await this.redis.get(key);
    if (cached) {
      return JSON.parse(cached) as NftItem[];
    }
    const result = await this.fetchNftsFromChain(address);
    await this.redis.set(key, JSON.stringify(result), CACHE_TTL.nfts);
    return result;
  }

  private async fetchNftsFromChain(address: string): Promise<NftItem[]> {
    if (this.network === 'solana' && this.metaplex.sdk) {
      const owner = new PublicKey(address);
      const nfts = await this.metaplex.sdk.nfts().findAllByOwner({ owner });
      return nfts.map((nft) => {
        const mintKey = 'mintAddress' in nft && nft.mintAddress ? (nft.mintAddress as { toBase58: () => string }).toBase58() : 'address' in nft && nft.address ? (nft.address as { toBase58: () => string }).toBase58() : '';
        return {
          mint: mintKey,
          name: (nft as { name?: string }).name ?? '',
          symbol: (nft as { symbol?: string }).symbol ?? '',
          network: this.network,
        } satisfies NftItem;
      });
    }
    if (this.evm.provider && this.moralis.isAvailable()) {
      const res = await this.moralis.sdk.EvmApi.nft.getWalletNFTs({
        address,
        chain: this.moralis.evmChainId,
      });
      const list = res.result ?? [];
      return (list as Array<{ nft?: { contractAddress?: string; name?: string; symbol?: string }; tokenId?: string }>).map((item) => ({
        contractAddress: (item.nft?.contractAddress ?? '').toLowerCase(),
        tokenId: item.tokenId,
        name: item.nft?.name ?? '',
        symbol: item.nft?.symbol ?? '',
        network: this.network,
      } satisfies NftItem));
    }
    return [];
  }
}
