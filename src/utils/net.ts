import * as THREE from 'three';
import { assetUrl } from './yield';

/**
 * VPN / Proxy / Slow-Network Resilient Asset Loader:
 *  - Limits concurrent downloads (MAX_CONCURRENT = 6) so VPN tunnels & Fastly CDN
 *    are never flooded with 35+ parallel streams on initial boot.
 *  - Uses AbortController per-attempt timeouts + exponential backoff retries (up to 4 attempts).
 *  - Adds ?r=<attempt> cache-busting query on retry so broken proxy cache entries are bypassed.
 *  - Same-origin credentials only (never forces CORS headers on local assets).
 *  - Never leaves Promise.all permanently hung on network errors or [object Event] rejections!
 */
const MAX_CONCURRENT = 6;
let activeCount = 0;
let totalStarted = 0;
let totalFinished = 0;
let progressCb: ((done: number, total: number) => void) | null = null;
const waitQueue: Array<() => void> = [];

export function setNetProgressListener(cb: ((done: number, total: number) => void) | null): void {
  progressCb = cb;
  if (cb && totalStarted > 0) cb(totalFinished, totalStarted);
}

function acquireSlot(): Promise<void> {
  if (activeCount < MAX_CONCURRENT) {
    activeCount++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    waitQueue.push(() => {
      activeCount++;
      resolve();
    });
  });
}

function releaseSlot(): void {
  activeCount = Math.max(0, activeCount - 1);
  const next = waitQueue.shift();
  if (next) next();
}

export interface FetchRetryOptions {
  timeoutMs?: number;
  retries?: number;
  responseType?: 'response' | 'json' | 'arrayBuffer' | 'blob';
}

function appendRetryParam(url: string, attempt: number): string {
  if (attempt <= 0) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}r=${attempt}`;
}

export function formatNetError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof Event !== 'undefined' && err instanceof Event) return `Network event: ${err.type}`;
  return String(err);
}

export async function fetchWithRetry(url: string, opts: FetchRetryOptions & { responseType: 'json' }): Promise<unknown>;
export async function fetchWithRetry(url: string, opts: FetchRetryOptions & { responseType: 'arrayBuffer' }): Promise<ArrayBuffer>;
export async function fetchWithRetry(url: string, opts: FetchRetryOptions & { responseType: 'blob' }): Promise<Blob>;
export async function fetchWithRetry(url: string, opts?: FetchRetryOptions): Promise<Response>;
export async function fetchWithRetry(url: string, opts: FetchRetryOptions = {}): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const maxRetries = opts.retries ?? 4;
  const responseType = opts.responseType ?? 'response';
  const backoffs = [450, 1100, 2400, 4000];
  let lastErr: unknown = new Error(`Failed to fetch ${url}`);
  totalStarted++;
  progressCb?.(totalFinished, totalStarted);

  try {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      await acquireSlot();
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const targetUrl = appendRetryParam(url, attempt);
        const res = await fetch(targetUrl, {
          signal: ctrl.signal,
          credentials: 'same-origin',
          cache: attempt > 0 ? 'reload' : 'default',
        });
        if (!res.ok) {
          const retryable = res.status === 429 || res.status >= 500 || res.status === 408;
          if (!retryable) {
            throw new Error(`HTTP ${res.status} for ${url}`);
          }
          throw new Error(`Retryable HTTP ${res.status} for ${url}`);
        }
        if (responseType === 'json') return await res.json();
        if (responseType === 'arrayBuffer') return await res.arrayBuffer();
        if (responseType === 'blob') return await res.blob();
        return res;
      } catch (err) {
        lastErr = err;
        const msg = formatNetError(err);
        if (/^HTTP 4(?!29|08)\d\d/.test(msg)) {
          throw err;
        }
        if (attempt < maxRetries - 1) {
          await new Promise((r) => setTimeout(r, backoffs[Math.min(attempt, backoffs.length - 1)]));
        }
      } finally {
        window.clearTimeout(timer);
        releaseSlot();
      }
    }
    throw lastErr;
  } finally {
    totalFinished++;
    progressCb?.(totalFinished, totalStarted);
  }
}

function makeFallbackCanvas(hex = '#9aa4ae'): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = 2;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, 2, 2);
  return c;
}

function decodeBlobToImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      reject(new Error('Image decode failed'));
    };
    img.src = objUrl;
  });
}

function loadImageDirect(url: string, timeoutMs: number): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = window.setTimeout(() => {
      img.src = '';
      resolve(null);
    }, timeoutMs);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

export async function loadImageResilient(relPath: string, timeoutMs = 15000): Promise<HTMLImageElement | null> {
  try {
    const blob = await fetchWithRetry(assetUrl(relPath), {
      responseType: 'blob',
      timeoutMs,
      retries: 4,
    });
    return await decodeBlobToImage(blob);
  } catch {
    // Fallback if a strict browser VPN extension blocks blob: image decoding
    return await loadImageDirect(assetUrl(relPath), timeoutMs);
  }
}

export interface ResilientTextureOptions {
  srgb?: boolean;
  repeat?: [number, number];
  clampS?: boolean;
  aniso?: number;
  fallbackHex?: string;
  timeoutMs?: number;
}

function applyTexOptions(tex: THREE.Texture, opts: ResilientTextureOptions): THREE.Texture {
  const [rx, ry] = opts.repeat ?? [1, 1];
  tex.wrapS = opts.clampS ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(rx, ry);
  if (opts.aniso) tex.anisotropy = opts.aniso;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.colorSpace = (opts.srgb ?? true) ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export async function loadTextureResilient(
  relPath: string,
  opts: ResilientTextureOptions = {}
): Promise<THREE.Texture> {
  const img = await loadImageResilient(relPath, opts.timeoutMs ?? 15000);
  if (img) {
    const tex = new THREE.Texture(img);
    return applyTexOptions(tex, opts);
  }
  const fallback = new THREE.CanvasTexture(makeFallbackCanvas(opts.fallbackHex ?? ((opts.srgb ?? true) ? '#9aa4ae' : '#8080ff')));
  return applyTexOptions(fallback, opts);
}

export function loadTextureSyncPlaceholder(
  relPath: string,
  opts: ResilientTextureOptions = {}
): THREE.Texture {
  const tex = new THREE.CanvasTexture(makeFallbackCanvas(opts.fallbackHex ?? ((opts.srgb ?? true) ? '#b8c2cc' : '#8080ff')));
  applyTexOptions(tex, opts);
  void loadImageResilient(relPath, opts.timeoutMs ?? 15000).then((img) => {
    if (!img) return;
    tex.image = img;
    tex.needsUpdate = true;
  });
  return tex;
}
