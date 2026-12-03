import { nip44 } from "nostr-tools";
import { finalizeEvent } from "nostr-tools/pure";
import { decode } from "nostr-tools/nip19";
import { subscribeAccumulate } from "@post/nostr-core";
import { useIdentityStore } from "@/lib/stores/identity";
import { useRelaysStore } from "@/lib/stores/relays";

export type AppDataKind = "note" | "task";

function dTagFor(kind: AppDataKind, id: string): string {
  return `post:${kind}:${id}`;
}

function tTagFor(kind: AppDataKind): string {
  return `post-${kind}`;
}

async function getCryptoHelpers(): Promise<{
  pubkey: string;
  encryptSelf: (plaintext: string) => Promise<string>;
  decryptSelf: (ciphertext: string) => Promise<string>;
  signTemplate: (tpl: { kind: number; tags: string[][]; content: string; created_at: number }) => Promise<any>;
} | null> {
  const { identity, passkeySecretKey, getSigner } = useIdentityStore.getState();
  if (!identity?.pubkey) return null;

  let sk: Uint8Array | null = null;
  if (identity.nsec) {
    const decoded = decode(identity.nsec);
    if (decoded.type === "nsec") sk = decoded.data;
  } else if (passkeySecretKey) {
    try {
      const bin = atob(passkeySecretKey);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      sk = bytes;
    } catch {}
  }

  if (sk) {
    const secret = sk;
    const convKey = nip44.v2.utils.getConversationKey(secret, identity.pubkey);
    return {
      pubkey: identity.pubkey,
      encryptSelf: async (plaintext) => nip44.v2.encrypt(plaintext, convKey),
      decryptSelf: async (ciphertext) => nip44.v2.decrypt(ciphertext, convKey),
      signTemplate: async (tpl) => finalizeEvent(tpl, secret),
    };
  }

  const signer = getSigner();
  if (!signer?.nip44) return null;
  const nip44Api = signer.nip44;
  return {
    pubkey: identity.pubkey,
    encryptSelf: async (plaintext) => nip44Api.encrypt(identity.pubkey, plaintext),
    decryptSelf: async (ciphertext) => nip44Api.decrypt(identity.pubkey, ciphertext),
    signTemplate: async (tpl) => {
      const signed = await signer.signEvent(tpl);
      return { ...tpl, ...signed, pubkey: identity.pubkey };
    },
  };
}

export async function publishAppDataItem<T extends { id: string }>(
  kind: AppDataKind,
  item: T,
): Promise<boolean> {
  const pool = useRelaysStore.getState().pool;
  const helpers = await getCryptoHelpers();
  if (!pool || !helpers) return false;

  try {
    const content = await helpers.encryptSelf(JSON.stringify(item));
    const event = await helpers.signTemplate({
      kind: 30078,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ["d", dTagFor(kind, item.id)],
        ["t", tTagFor(kind)],
      ],
      content,
    });
    const results = await pool.publish(event);
    for (const ok of results.values()) {
      if (ok) return true;
    }
  } catch (err) {
    console.warn(`Failed to publish ${kind} to Nostr:`, err);
  }
  return false;
}

export async function deleteAppDataItem(kind: AppDataKind, id: string): Promise<boolean> {
  const pool = useRelaysStore.getState().pool;
  const helpers = await getCryptoHelpers();
  if (!pool || !helpers) return false;

  try {
    const event = await helpers.signTemplate({
      kind: 5,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["a", `30078:${helpers.pubkey}:${dTagFor(kind, id)}`]],
      content: "",
    });
    const results = await pool.publish(event);
    for (const ok of results.values()) {
      if (ok) return true;
    }
  } catch (err) {
    console.warn(`Failed to delete ${kind} on Nostr:`, err);
  }
  return false;
}

export async function syncAppDataItems<T extends { id: string }>(kind: AppDataKind): Promise<T[]> {
  const pool = useRelaysStore.getState().pool;
  const helpers = await getCryptoHelpers();
  if (!pool || !helpers) return [];

  const [events, deletions] = await Promise.all([
    subscribeAccumulate<{ id: string; created_at: number; tags: string[][]; content: string }>(
      pool,
      [{ kinds: [30078], authors: [helpers.pubkey], "#t": [tTagFor(kind)], limit: 100 }],
      (evt, acc) => acc.push(evt),
      4000,
    ),
    subscribeAccumulate<{ tags: string[][] }>(
      pool,
      [{ kinds: [5], authors: [helpers.pubkey], limit: 100 }],
      (evt, acc) => acc.push(evt),
      3000,
    ),
  ]);

  const deletedDtags = new Set<string>();
  for (const del of deletions) {
    for (const tag of del.tags ?? []) {
      if (tag[0] === "a" && tag[1]?.startsWith(`30078:${helpers.pubkey}:post:${kind}:`)) {
        deletedDtags.add(tag[1].split(":").slice(2).join(":"));
      }
    }
  }

  const latestByD = new Map<string, { created_at: number; content: string }>();
  for (const evt of events) {
    const dTag = evt.tags?.find((t) => t[0] === "d")?.[1];
    if (!dTag || deletedDtags.has(dTag)) continue;
    const prev = latestByD.get(dTag);
    if (!prev || prev.created_at < evt.created_at) {
      latestByD.set(dTag, { created_at: evt.created_at, content: evt.content });
    }
  }

  const items: T[] = [];
  for (const entry of latestByD.values()) {
    try {
      const plaintext = await helpers.decryptSelf(entry.content);
      const parsed = JSON.parse(plaintext) as T;
      if (parsed?.id) items.push(parsed);
    } catch {}
  }
  return items;
}
