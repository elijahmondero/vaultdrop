import type { AdapterMode, HeartbeatTikTokStatus } from '@vaultdrop/shared';

export type AdapterStatus = {
  mode: AdapterMode;
  state: HeartbeatTikTokStatus;
  username: string;
  reconnectCount: number;
  lastEventAt: string | null;
  lastError: string | null;
};

export interface GiftAdapter {
  readonly mode: AdapterMode;
  start(): Promise<void>;
  stop(): Promise<void>;
  getStatus(): AdapterStatus;
}
