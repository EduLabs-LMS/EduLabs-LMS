/**
 * The browser's side of the video platform's two-devices rule (its src/devices.ts; player/src/device.ts is the reference):
 * one ECDSA key per browser, private half not exportable, that signs every playback start. The gateway checks it, not the LMS.
 */
export interface KeyStore {
  load(): Promise<CryptoKeyPair | undefined>;
  /** Keeps the pair unless one is already there, and returns the one kept (two tabs may both make one). */
  keep(pair: CryptoKeyPair): Promise<CryptoKeyPair>;
}
export type DeviceProof = { key: { kty: string; crv: string; x: string; y: string }; ts: number; sig: string };

const blocked = () => Object.assign(new Error('This browser cannot keep a device key (private window or blocked storage).'), { code: 'storage' });
function keyDb<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((done, fail) => {
    const open = indexedDB.open('edulabs-video', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => fail(blocked());
    open.onsuccess = () => {
      const tx = open.result.transaction('keys', mode);
      const request = action(tx.objectStore('keys'));
      tx.oncomplete = () => { open.result.close(); done(request.result as T); };
      tx.onabort = tx.onerror = () => { open.result.close(); fail(blocked()); };
    };
  });
}
export const browserKeyStore: KeyStore = {
  load: () => keyDb<CryptoKeyPair | undefined>('readonly', s => s.get('device')),
  async keep(pair) {
    await keyDb('readwrite', s => s.add(pair, 'device')).catch(() => undefined); // another tab got there first
    const kept = await keyDb<CryptoKeyPair | undefined>('readonly', s => s.get('device'));
    if (!kept) throw blocked();
    return kept;
  },
};

export function createDeviceProver(store: KeyStore, now: () => number = Date.now) {
  let pair: Promise<CryptoKeyPair> | null = null;
  const get = async () => (await store.load())
    ?? store.keep(await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair);
  return async function prove(videoId: string): Promise<DeviceProof> {
    pair ??= get().catch((error: unknown) => { pair = null; throw error; });
    const { publicKey, privateKey } = await pair;
    const jwk = await crypto.subtle.exportKey('jwk', publicKey) as DeviceProof['key'];
    const ts = Math.floor(now() / 1000);
    const signed = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(`edulabs-device-v1\n${videoId}\n${ts}`)));
    const sig = btoa(Array.from(signed, b => String.fromCharCode(b)).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    return { key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, ts, sig };
  };
}
