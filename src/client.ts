import { RestClient } from '@siebly/hyperliquid-api';
import type { ClientConfig, Network } from './types.js';

export function createHyperliquidClient(config: ClientConfig = {}): {
  client: RestClient;
  network: Network;
} {
  const testnet = Boolean(config.testnet);
  const privateKey = config.privateKey ?? process.env.HL_PRIVATE_KEY ?? undefined;
  const walletAddress = config.walletAddress ?? process.env.HL_WALLET_ADDRESS ?? undefined;

  const client = new RestClient({
    testnet,
    ...(privateKey ? { privateKey } : {}),
    ...(walletAddress ? { walletAddress } : {}),
  });

  return {
    client,
    network: testnet ? 'testnet' : 'mainnet',
  };
}
