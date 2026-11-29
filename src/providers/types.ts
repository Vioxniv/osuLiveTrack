import type { StateStore } from '../core/state-store.js';
import type { PublicConfig } from '../core/types.js';

export interface ProviderContext {
  getConfig(): PublicConfig;
  stateStore: StateStore;
}

export interface DataProvider {
  readonly name: string;
  start(ctx: ProviderContext): Promise<void>;
  stop(): Promise<void>;
  refresh?(): Promise<void>;
}
