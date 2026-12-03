import { create } from "zustand";
import { fetchProfile as fetchProfileFromCore, batchFetchProfiles as batchFetchProfilesFromCore } from "@post/nostr-core";
import { useRelaysStore } from "@/lib/stores/relays";
import type { Profile } from "@post/nostr-core";

const PROFILES_CACHE_KEY = "nostr-profiles-cache";

function loadCachedProfiles(): Record<string, Profile> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(PROFILES_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveCachedProfiles(byPubkey: Record<string, Profile>): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(PROFILES_CACHE_KEY, JSON.stringify(byPubkey));
  } catch {}
}

interface ProfilesState {
  byPubkey: Record<string, Profile>;
  fetchProfile: (pubkey: string) => Promise<Profile | null>;
  batchFetchProfiles: (pubkeys: string[]) => Promise<void>;
}

export const useProfilesStore = create<ProfilesState>((set, get) => ({
  byPubkey: loadCachedProfiles(),

  async fetchProfile(pubkey: string) {
    const cached = get().byPubkey[pubkey];
    if (cached) return cached;

    const pool = useRelaysStore.getState().pool;
    if (!pool) return null;

    const profile = await fetchProfileFromCore(pool, pubkey);
    if (profile) {
      set((state) => {
        const next = { ...state.byPubkey, [pubkey]: profile };
        saveCachedProfiles(next);
        return { byPubkey: next };
      });
    }
    return profile;
  },

  async batchFetchProfiles(pubkeys: string[]) {
    const pool = useRelaysStore.getState().pool;
    if (!pool) return;

    const uncached = pubkeys.filter((pk) => !get().byPubkey[pk]);
    if (uncached.length === 0) return;

    const resolved = await batchFetchProfilesFromCore(pool, uncached);
    if (resolved.size > 0) {
      set((state) => {
        const next = { ...state.byPubkey, ...Object.fromEntries(resolved) };
        saveCachedProfiles(next);
        return { byPubkey: next };
      });
    }
  },
}));
