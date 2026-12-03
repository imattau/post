import type { Identity } from "@post/nostr-core";
import type { KeyStore } from "@post/nostr-core";
import { nsecEncode } from "nostr-tools/nip19";
import { generateId } from "@/lib/utils";

declare global {
  interface Window {
    __TAURI__?: Record<string, unknown>;
  }
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && !!window.__TAURI__;
}

async function getOrCreateVaultPassword(): Promise<string> {
  if (!isTauri()) throw new Error("Not in Tauri environment");
  const { Store } = await import("@tauri-apps/plugin-store");
  const store = await (Store.load("post-vault.json") as Promise<any>);
  const existing = await store.get("vault-password") as string | null;
  if (existing) return existing;
  const password = generateId();
  await store.set("vault-password", password);
  await store.save();
  return password;
}

async function getStrongholdStore() {
  if (!isTauri()) throw new Error("Not in Tauri environment");
  const { Stronghold } = await import("@tauri-apps/plugin-stronghold");
  const { appDataDir } = await import("@tauri-apps/api/path");

  const vaultPassword = await getOrCreateVaultPassword();
  const vaultPath = `${await appDataDir()}/post-vault.hold`;
  const stronghold = await Stronghold.load(vaultPath, vaultPassword);

  let client;
  try {
    client = await stronghold.loadClient("post-client");
  } catch {
    client = await stronghold.createClient("post-client");
  }

  return { stronghold, store: client.getStore() };
}

const SESSION_KEY = "nostr-identity";

export function createTauriKeyStore(): KeyStore {
  let cached: Identity | null = null;
  let nsecPromise: Promise<string | null> | null = null;

  return {
    async load(): Promise<Identity | null> {
      if (cached) return cached;
      try {
        const raw = localStorage.getItem(SESSION_KEY);
        if (!raw) return null;
        cached = JSON.parse(raw) as Identity;

        const lastMethod = (() => { try { return localStorage.getItem("nostr-last-method"); } catch { return null; } })();
        const usesExternalSigner = lastMethod === "nip46" || lastMethod === "nip07" || lastMethod === "passkey";
        if (!cached.nsec && !usesExternalSigner) {
          if (!nsecPromise) {
            nsecPromise = (async () => {
              try {
                const { store } = await getStrongholdStore();
                const data = await store.get("nostr-nsec") as number[] | null;
                if (data && data.length > 0) {
                  const sk = new Uint8Array(data);
                  return nsecEncode(sk);
                }
              } catch {}
              return null;
            })();
          }
          const nsec = await nsecPromise;
          if (nsec) {
            cached = { ...cached, nsec };
          }
        }

        return cached;
      } catch {
        return null;
      }
    },
    save(identity: Identity): void {
      cached = identity;
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify({ ...identity, nsec: null }));
      } catch (e) { console.error("Failed to save identity to localStorage:", e); }
      if (identity.nsec) {
        getStrongholdStore().then(({ stronghold, store }) => {
          const data = Array.from(new TextEncoder().encode(identity.nsec!));
          store.insert("nostr-nsec", data).then(() => stronghold.save());
        }).catch((e) => { console.error("Failed to save nsec to Stronghold:", e); });
      } else {
        getStrongholdStore().then(({ stronghold, store }) => {
          store.remove("nostr-nsec").then(() => stronghold.save());
        }).catch(() => {});
      }
    },
    clear(): void {
      cached = null;
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch (e) { console.error("Failed to remove identity from localStorage:", e); }
      getStrongholdStore().then(({ stronghold, store }) => {
        store.remove("nostr-nsec").then(() => stronghold.save());
      }).catch((e) => { console.error("Failed to remove nsec from Stronghold:", e); });
    },
  };
}
