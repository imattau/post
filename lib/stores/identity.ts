"use client";

import { create } from "zustand";
import { createKeyStore, generateKey, importFromNsec } from "@post/nostr-core";
import { getPublicKey, finalizeEvent } from "nostr-tools/pure";
import { npubEncode, decode } from "nostr-tools/nip19";
import { useRelaysStore } from "@/lib/stores/relays";
import { useProfilesStore } from "@/lib/stores/profiles";
import type { Identity } from "@/lib/types";
import { isTauri, createTauriKeyStore } from "@/lib/tauri";

const LAST_METHOD_KEY = "nostr-last-method";
const NIP46_URI_KEY = "nostr-nip46-uri";
const NIP46_SESSION_KEY = "nostr-nip46-session";

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

export interface Nip07Signer {
  getPublicKey(): Promise<string>;
  signEvent(event: { kind: number; tags: string[][]; content: string; created_at: number }): Promise<{ sig: string }>;
  getRelays?(): Promise<Record<string, { read: boolean; write: boolean }>>;
  nip44?: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
    decrypt(pubkey: string, ciphertext: string): Promise<string>;
  };
}

export interface PasskeySignerWrapper {
  getPublicKey(): string;
  signEvent(e: any): Promise<{ sig: string }>;
  destroy(): void;
}

declare global {
  interface Window {
    nostr?: Nip07Signer;
  }
}

interface IdentityState {
  identity: Identity | null;
  keyStore: ReturnType<typeof createKeyStore> | null;
  usingNip07: boolean;
  usingNip46: boolean;
  usingPasskey: boolean;
  nip07Available: boolean;
  isNewUser: boolean;
  passkeySigner: PasskeySignerWrapper | null;
  passkeySecretKey: string | null;
  nip46Signer: {
    getPublicKey(): Promise<string>;
    signEvent(e: any): Promise<{ sig: string }>;
    nip44Encrypt(to: string, content: string): Promise<string>;
    nip44Decrypt(from: string, content: string): Promise<string>;
  } | null;
  needsPasskeyReauth: boolean;
  setIdentity: (identity: Identity) => void;
  createOrImport: (nsec?: string, storeNsec?: boolean) => Promise<Identity>;
  connectNip07: () => Promise<Identity>;
  createPasskeyIdentity: () => Promise<Identity>;
  unlockPasskeyIdentity: () => Promise<Identity>;
  connectNip46: (uri: string, clientSecretKey?: Uint8Array, signal?: AbortSignal) => Promise<Identity>;
  bootstrap: () => Promise<void>;
  logout: () => void;
  refreshProfile: () => Promise<void>;
  publishProfile: (profile: { displayName: string; username: string; about: string; picture?: string }) => Promise<void>;
  getSigner: () => Nip07Signer | null;
}

function getKeyStore() {
  return isTauri() ? createTauriKeyStore() : createKeyStore();
}

const PASSKEY_RECORD_KEY = "nostr-passkey-record";

export const useIdentityStore = create<IdentityState>((set, get) => ({
  identity: null,
  keyStore: null,
  usingNip07: false,
  usingNip46: false,
  usingPasskey: false,
  nip07Available: typeof window !== "undefined" && !!window.nostr,
  isNewUser: false,
  passkeySigner: null,
  passkeySecretKey: null,
  nip46Signer: null,
  needsPasskeyReauth: false,

  setIdentity(identity: Identity) {
    const keyStore = getKeyStore();
    keyStore.save(identity);
    set({ identity, keyStore, isNewUser: false });
  },

  async createOrImport(nsec?: string, storeNsec = true): Promise<Identity> {
    const keyStore = getKeyStore();
    let keys: { npub: string; pubkey: string; nsec?: string };

    if (nsec) {
      const result = importFromNsec(nsec);
      if (result instanceof Error) throw result;
      keys = { ...result, nsec: storeNsec ? nsec : undefined };
    } else {
      const generated = generateKey();
      keys = generated;
    }

    const identity: Identity = {
      npub: keys.npub,
      nsec: keys.nsec ?? null,
      pubkey: keys.pubkey,
      nip05: null,
      nip05Verified: false,
      profile: null,
    };

    keyStore.save(identity);
    const method = nsec ? "existing-key" : "os-keychain";
    try { localStorage.setItem(LAST_METHOD_KEY, method); } catch {}
    set({ identity, keyStore, usingNip07: false, usingNip46: false, usingPasskey: false, passkeySigner: null, passkeySecretKey: null, nip46Signer: null, needsPasskeyReauth: false, isNewUser: !nsec });
    return identity;
  },

  async connectNip07(): Promise<Identity> {
    if (!window.nostr) throw new Error("Signer not available");

    const pubkey = await window.nostr.getPublicKey();
    const npub = npubEncode(pubkey);

    const identity: Identity = {
      npub,
      nsec: null,
      pubkey,
      nip05: null,
      nip05Verified: false,
      profile: null,
    };

    const keyStore = createKeyStore();
    keyStore.save(identity);
    try { localStorage.setItem(LAST_METHOD_KEY, "nip07"); } catch {}
    set({ identity, keyStore, usingNip07: true, usingNip46: false, usingPasskey: false, passkeySigner: null, passkeySecretKey: null, nip46Signer: null, needsPasskeyReauth: false, isNewUser: false });
    return identity;
  },

  async createPasskeyIdentity(): Promise<Identity> {
    const { registerPasskeyIdentity, buildPasskeySignerShim } = await import("nostr-passkey");
    const { secretKey, pubkey, record } = await registerPasskeyIdentity({ rpName: "Nostr Suite" });
    const npub = npubEncode(pubkey);

    try {
      localStorage.setItem(PASSKEY_RECORD_KEY, JSON.stringify(record));
    } catch {}

    const identity: Identity = {
      npub,
      nsec: null,
      pubkey,
      nip05: null,
      nip05Verified: false,
      profile: null,
    };

    const keyStore = getKeyStore();
    keyStore.save(identity);

    const shim = buildPasskeySignerShim(secretKey);
    const passkeySigner: PasskeySignerWrapper = {
      getPublicKey: () => pubkey,
      signEvent: (e) => shim.signEvent(e),
      destroy: () => shim.destroy(),
    };
    const passkeySecretKey = btoa(String.fromCharCode(...new Uint8Array(secretKey)));
    try { localStorage.setItem(LAST_METHOD_KEY, "passkey"); } catch {}
    set({ identity, keyStore, usingPasskey: true, usingNip07: false, usingNip46: false, passkeySigner, passkeySecretKey, nip46Signer: null, needsPasskeyReauth: false, isNewUser: true });
    return identity;
  },

  async unlockPasskeyIdentity(): Promise<Identity> {
    const { unlockPasskeyIdentity, buildPasskeySignerShim } = await import("nostr-passkey");
    const { secretKey, pubkey } = await unlockPasskeyIdentity();
    const npub = npubEncode(pubkey);

    const keyStore = getKeyStore();
    let existing = await keyStore.load();
    if (existing && existing.pubkey !== pubkey) {
      existing = null;
    }
    const identity: Identity = existing ?? {
      npub,
      nsec: null,
      pubkey,
      nip05: null,
      nip05Verified: false,
      profile: null,
    };
    if (!existing) keyStore.save(identity);

    const shim = buildPasskeySignerShim(secretKey);
    const passkeySigner: PasskeySignerWrapper = {
      getPublicKey: () => pubkey,
      signEvent: (e) => shim.signEvent(e),
      destroy: () => shim.destroy(),
    };
    const passkeySecretKey = btoa(String.fromCharCode(...new Uint8Array(secretKey)));
    try { localStorage.setItem(LAST_METHOD_KEY, "passkey"); } catch {}
    set({ identity, keyStore, usingPasskey: true, usingNip07: false, usingNip46: false, passkeySigner, passkeySecretKey, nip46Signer: null, needsPasskeyReauth: false, isNewUser: !existing });
    return identity;
  },

  async connectNip46(uri: string, clientSecretKey?: Uint8Array, signal?: AbortSignal): Promise<Identity> {
    const { BunkerSigner, parseBunkerInput } = await import("nostr-tools/nip46");
    const { generateSecretKey } = await import("nostr-tools/pure");

    const sk = clientSecretKey ?? generateSecretKey();
    let signer;
    if (uri.startsWith("nostrconnect://")) {
      const fromUriPromise = BunkerSigner.fromURI(sk, uri, {}, 300_000);
      if (signal) {
        signer = await new Promise<Awaited<ReturnType<typeof BunkerSigner.fromURI>>>((resolve, reject) => {
          if (signal.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
          signal.addEventListener("abort", onAbort, { once: true });
          fromUriPromise.then(
            (s) => {
              signal.removeEventListener("abort", onAbort);
              if (signal.aborted) {
                void s.close();
                reject(new DOMException("Aborted", "AbortError"));
              } else {
                resolve(s);
              }
            },
            (err) => {
              signal.removeEventListener("abort", onAbort);
              reject(err);
            },
          );
        });
      } else {
        signer = await fromUriPromise;
      }
    } else {
      const bp = await parseBunkerInput(uri);
      if (!bp) {
        throw new Error("Invalid bunker or nostrconnect URI");
      }
      signer = BunkerSigner.fromBunker(sk, bp);
      await signer.connect();
    }
    const pubkey = await signer.getPublicKey();
    const npub = npubEncode(pubkey);

    const identity: Identity = {
      npub,
      nsec: null,
      pubkey,
      nip05: null,
      nip05Verified: false,
      profile: null,
    };

    const nip46Signer: IdentityState["nip46Signer"] = {
      getPublicKey: () => signer.getPublicKey(),
      signEvent: (e) => signer.signEvent(e),
      nip44Encrypt: (to: string, content: string) => signer.nip44Encrypt(to, content),
      nip44Decrypt: (from: string, content: string) => signer.nip44Decrypt(from, content),
    };

    try {
      localStorage.setItem(LAST_METHOD_KEY, "nip46");
      localStorage.setItem(NIP46_SESSION_KEY, JSON.stringify({ bp: signer.bp, clientSecretKey: bytesToHex(sk) }));
      if (!uri.startsWith("nostrconnect://")) {
        localStorage.setItem(NIP46_URI_KEY, uri);
      } else {
        localStorage.removeItem(NIP46_URI_KEY);
      }
    } catch {}
    const keyStore = getKeyStore();
    keyStore.save(identity);
    set({ identity, keyStore, usingNip07: false, usingNip46: true, usingPasskey: false, passkeySigner: null, passkeySecretKey: null, nip46Signer, needsPasskeyReauth: false, isNewUser: false });
    return identity;
  },

  async bootstrap(): Promise<void> {
    const keyStore = getKeyStore();
    const identity = await keyStore.load();
    if (!identity) return;

    const lastMethod = (() => { try { return localStorage.getItem(LAST_METHOD_KEY); } catch { return null; } })();

    if (lastMethod === "nip07" && typeof window !== "undefined" && window.nostr) {
      set({ identity, keyStore, usingNip07: true, usingNip46: false, passkeySigner: null, passkeySecretKey: null, nip46Signer: null, needsPasskeyReauth: false });
    } else if (lastMethod === "nip46") {
      const sessionRaw = (() => { try { return localStorage.getItem(NIP46_SESSION_KEY); } catch { return null; } })();
      const uri = (() => { try { return localStorage.getItem(NIP46_URI_KEY); } catch { return null; } })();
      if (sessionRaw) {
        try {
          const { BunkerSigner } = await import("nostr-tools/nip46");
          const session = JSON.parse(sessionRaw) as { bp: Parameters<typeof BunkerSigner.fromBunker>[1]; clientSecretKey: string };
          const signer = BunkerSigner.fromBunker(hexToBytes(session.clientSecretKey), session.bp);
          const nip46Signer: IdentityState["nip46Signer"] = {
            getPublicKey: () => signer.getPublicKey(),
            signEvent: (e) => signer.signEvent(e),
            nip44Encrypt: (to: string, content: string) => signer.nip44Encrypt(to, content),
            nip44Decrypt: (from: string, content: string) => signer.nip44Decrypt(from, content),
          };
          set({ identity, keyStore, usingNip07: false, usingNip46: true, usingPasskey: false, passkeySigner: null, passkeySecretKey: null, nip46Signer, needsPasskeyReauth: false });
          void signer.connect().catch(() => {});
        } catch {
          get().logout();
        }
      } else if (uri && !uri.startsWith("nostrconnect://")) {
        try {
          const { BunkerSigner, parseBunkerInput } = await import("nostr-tools/nip46");
          const { generateSecretKey } = await import("nostr-tools/pure");
          const clientSecretKey = generateSecretKey();
          const bp = await parseBunkerInput(uri);
          if (!bp) throw new Error("Invalid bunker URI");
          const signer = BunkerSigner.fromBunker(clientSecretKey, bp);
          const nip46Signer: IdentityState["nip46Signer"] = {
            getPublicKey: () => signer.getPublicKey(),
            signEvent: (e) => signer.signEvent(e),
            nip44Encrypt: (to: string, content: string) => signer.nip44Encrypt(to, content),
            nip44Decrypt: (from: string, content: string) => signer.nip44Decrypt(from, content),
          };
          try {
            localStorage.setItem(NIP46_SESSION_KEY, JSON.stringify({ bp: signer.bp, clientSecretKey: bytesToHex(clientSecretKey) }));
          } catch {}
          set({ identity, keyStore, usingNip07: false, usingNip46: true, usingPasskey: false, passkeySigner: null, passkeySecretKey: null, nip46Signer, needsPasskeyReauth: false });
          void signer.connect().catch(() => {});
        } catch {
          get().logout();
        }
      } else {
        // One-time nostrconnect:// QR URI cannot be reused across restarts without NIP46_SESSION_KEY
        get().logout();
      }
    } else if (lastMethod === "passkey") {
      set({ identity, keyStore, usingNip46: false, passkeySigner: null, passkeySecretKey: null, nip46Signer: null, needsPasskeyReauth: true });
    } else {
      set({ identity, keyStore, usingNip46: false, passkeySigner: null, passkeySecretKey: null, nip46Signer: null, needsPasskeyReauth: false });
    }
  },

  logout: () => {
    const { keyStore, passkeySigner } = get();
    keyStore?.clear();
    passkeySigner?.destroy();
    try {
      localStorage.removeItem(PASSKEY_RECORD_KEY);
      localStorage.removeItem(LAST_METHOD_KEY);
      localStorage.removeItem(NIP46_URI_KEY);
      localStorage.removeItem(NIP46_SESSION_KEY);
    } catch {}
    set({ identity: null, keyStore: null, usingNip07: false, usingNip46: false, usingPasskey: false, passkeySigner: null, passkeySecretKey: null, nip46Signer: null, needsPasskeyReauth: false, isNewUser: false });
  },

  async refreshProfile() {
    const { identity } = get();
    if (!identity?.pubkey) return;
    const profile = await useProfilesStore.getState().fetchProfile(identity.pubkey);
    if (profile) {
      set((state) => {
        const updated = state.identity ? { ...state.identity, profile, nip05: profile.nip05 ?? null } : null;
        if (updated) get().keyStore?.save(updated);
        return { identity: updated };
      });
    }
  },

  async publishProfile(profileData: { displayName: string; username: string; about: string; picture?: string }) {
    const { identity, usingNip07, passkeySigner } = get();
    if (!identity) throw new Error("Cannot publish profile");

    const pool = useRelaysStore.getState().pool;
    if (!pool) throw new Error("Cannot publish profile");

    let signedEvent: any;

    if (usingNip07 && window.nostr) {
      const pubkey = await window.nostr.getPublicKey();
      const event = {
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify({
          name: profileData.username,
          display_name: profileData.displayName,
          about: profileData.about,
          picture: profileData.picture,
        }),
        pubkey,
      };
      const sig = await window.nostr.signEvent(event);
      signedEvent = { ...event, sig, id: "" };
    } else if (passkeySigner) {
      const pubkey = passkeySigner.getPublicKey();
      const event = {
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify({
          name: profileData.username,
          display_name: profileData.displayName,
          about: profileData.about,
          picture: profileData.picture,
        }),
        pubkey,
      };
      const sig = await passkeySigner.signEvent(event);
      signedEvent = { ...event, sig, id: "" };
    } else if (get().usingNip46 && get().nip46Signer) {
      const pubkey = await get().nip46Signer!.getPublicKey();
      const event = {
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify({
          name: profileData.username,
          display_name: profileData.displayName,
          about: profileData.about,
          picture: profileData.picture,
        }),
        pubkey,
      };
      const sig = await get().nip46Signer!.signEvent(event);
      signedEvent = { ...event, sig, id: "" };
    } else if (identity.nsec) {
      const nsecDecoded = decode(identity.nsec);
      if (nsecDecoded.type !== "nsec") throw new Error("Invalid nsec");
      const sk = nsecDecoded.data;
      const eventTemplate = {
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify({
          name: profileData.username,
          display_name: profileData.displayName,
          about: profileData.about,
          picture: profileData.picture,
        }),
      };
      signedEvent = finalizeEvent(eventTemplate, sk);
    } else {
      throw new Error("Cannot publish profile");
    }

    await pool.publish(signedEvent);

    set((state) => {
      const updated = state.identity ? {
        ...state.identity,
        profile: {
          name: profileData.username,
          displayName: profileData.displayName,
          about: profileData.about,
          picture: profileData.picture ?? "",
          banner: "",
          website: "",
          nip05: "",
          lud06: "",
          lud16: "",
        },
      } : null;
      if (updated) get().keyStore?.save(updated);
      return { identity: updated, isNewUser: false };
    });
  },

  getSigner: () => {
    const { usingNip07, usingNip46, nip46Signer, usingPasskey, passkeySigner, identity } = get();
    if (usingNip07 && window.nostr) {
      return window.nostr;
    }
    if (usingNip46 && nip46Signer) {
      return {
        getPublicKey: async () => nip46Signer.getPublicKey(),
        signEvent: async (event: any) => nip46Signer.signEvent(event),
        nip44: {
          encrypt: async (pubkey: string, plaintext: string) => nip46Signer.nip44Encrypt(pubkey, plaintext),
          decrypt: async (pubkey: string, ciphertext: string) => nip46Signer.nip44Decrypt(pubkey, ciphertext),
        },
      } as Nip07Signer;
    }
    if (usingPasskey && passkeySigner) {
      const passkeySkB64 = get().passkeySecretKey;
      return {
        getPublicKey: async () => identity?.pubkey ?? "",
        signEvent: async (event: any) => passkeySigner.signEvent(event),
        ...(passkeySkB64 ? {
          nip44: {
            encrypt: async (pubkey: string, plaintext: string) => {
              const { nip44 } = await import("nostr-tools");
              const bin = atob(passkeySkB64);
              const sk = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) sk[i] = bin.charCodeAt(i);
              return nip44.v2.encrypt(plaintext, nip44.v2.utils.getConversationKey(sk, pubkey));
            },
            decrypt: async (pubkey: string, ciphertext: string) => {
              const { nip44 } = await import("nostr-tools");
              const bin = atob(passkeySkB64);
              const sk = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) sk[i] = bin.charCodeAt(i);
              return nip44.v2.decrypt(ciphertext, nip44.v2.utils.getConversationKey(sk, pubkey));
            },
          },
        } : {}),
      } as Nip07Signer;
    }
    return null;
  },
}));
