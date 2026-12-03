import type { RelayPool } from "@post/nostr-core";
import { decryptEvent, createKeyStore, parseMessagePayloadAndUnwrap, extractSubject } from "@post/nostr-core";
import type { Message } from "@post/nostr-core";
import { nip17 } from "nostr-tools";
import type { NostrEvent } from "nostr-tools";
import { decode } from "nostr-tools/nip19";
import { graph, putNode, getNodesOrdered, addEdge, ensureConversation, EDGE, messageSearchText } from "./db/poly";
import { useMessagesStore } from "./stores/messages";
import { useRelaysStore } from "./stores/relays";
import { useGroupsStore } from "./stores/groups";
import { useIdentityStore } from "./stores/identity";

const SEEN_EVENTS_KEY = "nostr-seen-events";
let unsubscribe: (() => void) | null = null;
let groupResubscribe: (() => void) | null = null;
const seenEventIds = new Set<string>();

function loadSeenEventIds() {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(SEEN_EVENTS_KEY);
    if (!raw) return;
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) {
      for (const id of arr) {
        if (typeof id === "string") seenEventIds.add(id);
      }
    }
  } catch {}
}

function markEventSeen(id: string) {
  seenEventIds.add(id);
  if (typeof window === "undefined") return;
  try {
    const recent = Array.from(seenEventIds).slice(-500);
    localStorage.setItem(SEEN_EVENTS_KEY, JSON.stringify(recent));
  } catch {}
}

// Serialize NIP-46/NIP-07 decrypt RPCs so initial sync doesn't overwhelm a remote signer.
let activeDecrypts = 0;
const decryptQueue: Array<() => void> = [];
async function withDecryptSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeDecrypts >= 1) {
    await new Promise<void>((resolve) => decryptQueue.push(resolve));
  }
  activeDecrypts++;
  try {
    return await fn();
  } finally {
    activeDecrypts--;
    decryptQueue.shift()?.();
  }
}

async function decryptWithRetry(
  decrypt: (pubkey: string, ciphertext: string) => Promise<string>,
  pubkey: string,
  ciphertext: string,
): Promise<string> {
  try {
    return await decrypt(pubkey, ciphertext);
  } catch {
    await new Promise((r) => setTimeout(r, 400));
    return await decrypt(pubkey, ciphertext);
  }
}

function applyMailRules(msg: Message): Message {
  if (typeof window === "undefined") return msg;
  try {
    const raw = localStorage.getItem("post-mail-rules");
    if (!raw) return msg;
    const rules = JSON.parse(raw) as Array<{ match: string; action: string }>;
    if (!Array.isArray(rules) || rules.length === 0) return msg;
    const hay = `${msg.subject ?? ""} ${msg.content ?? ""} ${msg.pubkey ?? ""}`.toLowerCase();
    let next = msg;
    for (const rule of rules) {
      if (!rule.match || !hay.includes(rule.match.toLowerCase())) continue;
      if (rule.action === "archive") next = { ...next, archived: true, mailbox: "archive" };
      else if (rule.action === "star") next = { ...next, starred: true };
      else if (rule.action === "mark-read") next = { ...next, read: true };
    }
    return next;
  } catch {
    return msg;
  }
}

function buildMessage(
  source: { id: string; kind: number; pubkey: string; content: string; created_at: number; tags: string[][] },
  identity: { pubkey: string },
  body: string,
  subject: string | undefined,
  attachments: Message["attachments"],
  isGiftWrapped: boolean,
  recipientPubkey?: string,
): Message {
  return applyMailRules({
    id: source.id,
    kind: source.kind,
    pubkey: source.pubkey,
    recipientPubkey: recipientPubkey ?? identity.pubkey,
    content: body,
    raw: source.content,
    createdAt: source.created_at > 0 && source.created_at < 1e12 ? source.created_at * 1000 : source.created_at,
    tags: source.tags,
    subject: subject ?? extractSubject({ tags: source.tags, content: source.content } as any),
    preview: body.replace(/\n/g, " ").slice(0, 120),
    read: false,
    starred: false,
    archived: false,
    snoozedUntil: null,
    spam: false,
    mailbox: recipientPubkey === undefined && source.pubkey === identity.pubkey ? "sent" : "inbox",
    relayUrls: [],
    attachments,
    isEncrypted: true,
    isGiftWrapped,
    deliveryStatus: "delivered",
  });
}

function parseMessagePayloadFallback(plaintext: string): {
  body: string;
  subject: string | undefined;
  attachments: Message["attachments"];
  conversationId: string | undefined;
  groupKey: { pubkey: string; privkey: string } | undefined;
} {
  try {
    const parsed = JSON.parse(plaintext);
    if (parsed && typeof parsed === "object" && parsed.v === 1) {
      const attachments: Message["attachments"] = (parsed.attachments || []).map((att: any) => ({
        id: att.sha256 ?? att.url,
        fileName: att.fileName || "Untitled",
        mimeType: att.mimeType || "application/octet-stream",
        sizeBytes: att.sizeBytes || 0,
        sha256: att.sha256,
        url: att.url,
        storedInDrive: false,
        encrypted: Boolean(att.encryptedKey && att.fileIv),
        fileIv: att.fileIv,
      }));
      return {
        body: parsed.body || "",
        subject: parsed.subject,
        attachments,
        conversationId: parsed.conversationId,
        groupKey: parsed.groupKey,
      };
    }
  } catch {
    // Plain text message
  }
  return { body: plaintext, subject: undefined, attachments: [], conversationId: undefined, groupKey: undefined };
}

function getReplyTo(tags: string[][]): string | null {
  return tags.find((t) => t[0] === "e")?.[1] ?? null;
}

function getConversationId(tags: string[][]): string | null {
  return tags.find((t) => t[0] === "conversation")?.[1] ?? null;
}

async function loadSk(): Promise<Uint8Array | null> {
  const passkeySecretKey = useIdentityStore.getState().passkeySecretKey;
  if (passkeySecretKey) {
    try {
      const bin = atob(passkeySecretKey);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    } catch {}
  }
  const identity = useIdentityStore.getState().identity ?? await createKeyStore().load();
  if (!identity?.nsec) return null;
  const decoded = decode(identity.nsec);
  if (decoded.type !== "nsec") return null;
  return decoded.data;
}

async function saveGroupKeyIfPresent(parsed: { groupKey: { pubkey: string; privkey: string } | undefined; conversationId: string | undefined }, rumorTags: string[][]) {
  if (parsed.groupKey && parsed.conversationId) {
    const members = rumorTags
      .filter((t) => t[0] === "p")
      .map((t) => ({ pubkey: t[1], npub: "", name: t[1].slice(0, 12), avatarUrl: "", isGroup: false }));
    await useGroupsStore.getState().saveReceivedGroupKey(
      parsed.conversationId,
      parsed.groupKey.pubkey,
      parsed.groupKey.privkey,
      members,
    );
    await resubscribeGroupPubkeys();
  }
}

export async function resubscribeGroupPubkeys() {
  if (!groupResubscribe) return;
  groupResubscribe();
  groupResubscribe = null;
  const pool = useRelaysStore.getState().pool;
  if (!pool) return;
  const keyStore = createKeyStore();
  const identity = await keyStore.load();
  if (!identity?.pubkey) return;
  const groupPubkeys = useGroupsStore.getState().getAllGroupPubkeys();
  if (groupPubkeys.length === 0) return;
  groupResubscribe = pool.subscribe(
    [{ kinds: [14, 1059], "#p": groupPubkeys, limit: 100 }],
    async (event) => {
      if (event.kind === 1059) {
        await handleKind1059(event, identity);
      } else {
        await handleKind14(event, identity);
      }
    }
  );
}

async function handleKind14(event: NostrEvent, identity: { pubkey: string }) {
  if (seenEventIds.has(event.id) || useMessagesStore.getState().byId[event.id]) return;
  markEventSeen(event.id);
  try {
    const sk = await loadSk();
    let plaintext: string;
    if (sk) {
      const keyStore = createKeyStore();
      plaintext = await decryptEvent(event, keyStore);
    } else {
      const signer = useIdentityStore.getState().getSigner();
      if (!signer?.nip44?.decrypt) return;
      const decrypt = signer.nip44.decrypt;
      plaintext = await withDecryptSlot(() => decryptWithRetry(decrypt, event.pubkey, event.content));
    }
    const parsed = sk
      ? parseMessagePayloadAndUnwrap(plaintext, sk, event.pubkey)
      : parseMessagePayloadFallback(plaintext);
    const { body, subject, attachments } = parsed;
    const msg = buildMessage(event, identity, body, subject, attachments, false);

    await saveGroupKeyIfPresent(parsed, event.tags);

    useMessagesStore.getState().ingestFromRelay(msg);
    await putNode('message', msg.id, msg as any, messageSearchText(msg as any));

    const replyTo = getReplyTo(event.tags);
    const convId = getConversationId(event.tags) ?? null;
    if (replyTo) await addEdge(msg.id, EDGE.REPLIES_TO, replyTo);
    if (convId) {
      await ensureConversation(convId);
      await addEdge(msg.id, EDGE.PART_OF, convId);
      await addEdge(convId, EDGE.HAS_PARTICIPANT, msg.pubkey);
      await addEdge(convId, EDGE.HAS_PARTICIPANT, msg.recipientPubkey);
    }
    await addEdge(msg.id, EDGE.SENT_BY, msg.pubkey);
    await addEdge(msg.id, EDGE.SENT_TO, msg.recipientPubkey);
  } catch (err) {
    console.warn("Failed to decrypt incoming event:", err);
  }
}

async function handleKind1059(event: NostrEvent, identity: { pubkey: string }) {
  if (seenEventIds.has(event.id) || useMessagesStore.getState().byId[event.id]) return;
  markEventSeen(event.id);
  try {
    const sk = await loadSk();
    const signer = useIdentityStore.getState().getSigner();

    let rumor: { id: string; kind: number; pubkey: string; content: string; created_at: number; tags: string[][] };
    let isGroup = false;
    let groupPubkey: string | undefined;

    if (sk) {
      try {
        rumor = nip17.unwrapEvent(event, sk) as unknown as { id: string; kind: number; pubkey: string; content: string; created_at: number; tags: string[][] };
      } catch {
        const result = useGroupsStore.getState().tryDecrypt(event);
        if (!result) return;
        rumor = result.rumor;
        isGroup = true;
        groupPubkey = event.tags.find((t) => t[0] === "p")?.[1];
      }
    } else if (signer?.nip44?.decrypt) {
      const decrypt = signer.nip44.decrypt;
      try {
        rumor = await withDecryptSlot(async () => {
          const sealJson = await decryptWithRetry(decrypt, event.pubkey, event.content);
          const seal = JSON.parse(sealJson) as NostrEvent;
          const rumorJson = await decryptWithRetry(decrypt, seal.pubkey, seal.content);
          const parsedRumor = JSON.parse(rumorJson) as { id?: string; kind?: number; pubkey?: string; content: string; created_at?: number; tags?: string[][] };
          return {
            id: parsedRumor.id || event.id,
            kind: parsedRumor.kind ?? 14,
            pubkey: parsedRumor.pubkey || seal.pubkey,
            content: parsedRumor.content ?? "",
            created_at: parsedRumor.created_at ?? seal.created_at ?? event.created_at,
            tags: Array.isArray(parsedRumor.tags) ? parsedRumor.tags : [],
          };
        });
      } catch {
        const result = useGroupsStore.getState().tryDecrypt(event);
        if (!result) return;
        rumor = result.rumor;
        isGroup = true;
        groupPubkey = event.tags.find((t) => t[0] === "p")?.[1];
      }
    } else {
      const result = useGroupsStore.getState().tryDecrypt(event);
      if (!result) return;
      rumor = result.rumor;
      isGroup = true;
      groupPubkey = event.tags.find((t) => t[0] === "p")?.[1];
    }

    const unwrapSk = isGroup && groupPubkey
      ? (() => {
          const group = useGroupsStore.getState().byPubkey[groupPubkey];
          if (!group) return sk;
          const bytes = new Uint8Array(group.privkey.length / 2);
          for (let i = 0; i < group.privkey.length; i += 2) bytes[i / 2] = parseInt(group.privkey.slice(i, i + 2), 16);
          return bytes;
        })()
      : sk;
    const { body, subject, attachments, conversationId, groupKey } = unwrapSk
      ? parseMessagePayloadAndUnwrap(rumor.content, unwrapSk, rumor.pubkey)
      : parseMessagePayloadFallback(rumor.content);
    const rumorRecipient = !isGroup && rumor.pubkey === identity.pubkey
      ? (rumor.tags.find((t) => t[0] === "p" && t[1] && t[1] !== identity.pubkey)?.[1] ?? identity.pubkey)
      : undefined;
    const msg = buildMessage(
      { ...rumor, kind: 1059 },
      identity,
      body,
      subject,
      attachments,
      true,
      isGroup ? groupPubkey : rumorRecipient,
    );

    await saveGroupKeyIfPresent({ groupKey, conversationId }, rumor.tags);

    useMessagesStore.getState().ingestFromRelay(msg);
    await putNode('message', msg.id, msg as any, messageSearchText(msg as any));

    const replyTo = getReplyTo(rumor.tags);
    const convId = conversationId ?? getConversationId(rumor.tags) ?? null;
    if (replyTo) await addEdge(msg.id, EDGE.REPLIES_TO, replyTo);
    if (convId) {
      await ensureConversation(convId);
      await addEdge(msg.id, EDGE.PART_OF, convId);
      await addEdge(convId, EDGE.HAS_PARTICIPANT, msg.pubkey);
      await addEdge(convId, EDGE.HAS_PARTICIPANT, msg.recipientPubkey);
    }
    await addEdge(msg.id, EDGE.SENT_BY, msg.pubkey);
    await addEdge(msg.id, EDGE.SENT_TO, msg.recipientPubkey);
  } catch (err) {
    console.warn("Failed to decrypt incoming event:", err);
  }
}

export async function startSync() {
  const pool = useRelaysStore.getState().pool;
  if (!pool) return;

  const keyStore = createKeyStore();
  const identity = await keyStore.load();

  if (!identity?.pubkey) return;

  stopSync();
  if (useMessagesStore.getState().ids.length > 0) {
    loadSeenEventIds();
  }

  await useGroupsStore.getState().loadFromCache();
  const groupPubkeys = useGroupsStore.getState().getAllGroupPubkeys();
  const pFilter = [identity.pubkey, ...groupPubkeys];
  if (pFilter.length === 0) return;

  unsubscribe = pool.subscribe(
    [{ kinds: [14, 1059], "#p": pFilter, limit: 100 }],
    async (event) => {
      if (event.kind === 1059) {
        await handleKind1059(event, identity);
      } else {
        await handleKind14(event, identity);
      }
    }
  );

  groupResubscribe = () => {}; // dummy to allow resubscribe to call it

  pool.subscribe(
    [{ kinds: [5], authors: [identity.pubkey], limit: 50 }],
    async (event) => {
      for (const tag of event.tags) {
        if (tag[0] === "e") {
          const deletedId = tag[1];
          const msg = useMessagesStore.getState().byId[deletedId];
          if (msg) {
            await useMessagesStore.getState().deleteMessage(deletedId);
          }
        }
      }
    }
  );
}

export function stopSync() {
  seenEventIds.clear();
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  if (groupResubscribe) {
    groupResubscribe();
    groupResubscribe = null;
  }
}

export async function loadCachedMessages(): Promise<void> {
  const messages = await getNodesOrdered<any>('message', 'createdAt');
  if (messages.length === 0) return;

  const byId: Record<string, Message> = {};
  const ids: string[] = [];
  for (const m of messages) {
    byId[m.id] = m;
    ids.push(m.id);
  }
  useMessagesStore.setState({ byId, ids, loading: false });
}
