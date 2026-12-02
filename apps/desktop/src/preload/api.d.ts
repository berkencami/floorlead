import type { FloorleadApi } from '../shared/api.ts';

declare global {
  interface Window {
    floorlead: FloorleadApi;
  }
}

export {};
