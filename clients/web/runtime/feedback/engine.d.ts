export const MOST: number;
export function rand(bytes: number): string;
/** A picture made small enough to send, as a JPEG data address. */
export function fromUrl(url: string): Promise<string>;
export function fromFile(file: Blob): Promise<string>;
export const canShoot: boolean;
/** Rejects with "notus" when what was shared is not this page: nothing was kept of it. */
export function shootTab(hide: (hidden: boolean) => void): Promise<string>;
/** Whether our speech server knows this language: "fr", "pt-PT"… */
export function hears(lang: string): boolean;
export function listen(
  speech: (wav: ArrayBuffer, live: boolean) => Promise<Response>,
  on: {
    on(): void;
    level(v: number): void;
    partial(words: string, sentence: number): void;
    final(words: string | null, sentence: number): void;
    off(why: "denied" | "nostt"): void;
    mic(open: boolean): void;
  },
  device?: string,
): { stop(): Promise<unknown> };
