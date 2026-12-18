import type { ConflictApi } from '../shared/types';

declare global {
  interface Window {
    api: ConflictApi;
  }
}

export {};
