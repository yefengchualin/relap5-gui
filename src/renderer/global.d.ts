import type { Relap5Api } from "../electron/preload";

declare global {
  interface Window {
    relap5: Relap5Api;
  }
}

export {};
