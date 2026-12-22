import type { AutoRepairApi } from '../shared/types';

declare global {
  interface Window {
    autoRepairAPI?: AutoRepairApi;
  }
}

export {};
