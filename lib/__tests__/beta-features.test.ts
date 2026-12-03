import { describe, it, expect, vi, beforeEach } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { nsecEncode, npubEncode } from "nostr-tools/nip19";
import { useIdentityStore } from "@/lib/stores/identity";
import { useRelaysStore } from "@/lib/stores/relays";

const { mockPutNode, mockGetNodes, mockPutNodes, mockClearNodes, mockWalkAncestors, mockGetEdgeTargets } = vi.hoisted(() => ({
  mockPutNode: vi.fn(async () => {}),
  mockGetNodes: vi.fn(async () => []),
  mockPutNodes: vi.fn(async () => {}),
  mockClearNodes: vi.fn(async () => {}),
  mockWalkAncestors: vi.fn(() => []),
  mockGetEdgeTargets: vi.fn(() => []),
}));

vi.mock("@/lib/db/poly", () => ({
  EDGE: {
    HAS_LABEL: "HAS_LABEL",
    IN_FOLDER: "IN_FOLDER",
    CHILD_OF: "CHILD_OF",
    BELONGS_TO: "BELONGS_TO",
    REPLIES_TO: "REPLIES_TO",
    PART_OF: "PART_OF",
    SENT_BY: "SENT_BY",
    SENT_TO: "SENT_TO",
    HAS_PARTICIPANT: "HAS_PARTICIPANT",
    HAS_MEMBER: "HAS_MEMBER",
    HAS_GUEST: "HAS_GUEST",
    SHARED_WITH: "SHARED_WITH",
  },
  putNode: mockPutNode,
  getNodes: mockGetNodes,
  putNodes: mockPutNodes,
  clearNodes: mockClearNodes,
  contactSearchText: vi.fn(() => ""),
  graph: {
    walkAncestors: mockWalkAncestors,
    getEdgeTargets: mockGetEdgeTargets,
    getEdgeSources: vi.fn(() => []),
  },
}));

describe("Nostr-backed Notes & Tasks (NIP-78 + NIP-44)", () => {
  let sk: Uint8Array;
  let pubkey: string;
  let publishedEvents: any[];

  beforeEach(() => {
    vi.clearAllMocks();
    sk = generateSecretKey();
    pubkey = getPublicKey(sk);
    publishedEvents = [];

    useIdentityStore.setState({
      identity: {
        npub: npubEncode(pubkey),
        nsec: nsecEncode(sk),
        pubkey,
        nip05: null,
        nip05Verified: false,
        profile: null,
      },
      passkeySecretKey: null,
      usingNip07: false,
      usingNip46: false,
      usingPasskey: false,
    });

    useRelaysStore.setState({
      pool: {
        publish: vi.fn(async (evt: any) => {
          publishedEvents.push(evt);
          return new Map([["wss://relay.ditto.pub", true]]);
        }),
        subscribe: vi.fn((filters: any[], cb: (evt: any) => void) => {
          const kind = filters?.[0]?.kinds?.[0];
          if (kind === 30078) {
            for (const evt of publishedEvents) {
              if (evt.kind === 30078) cb(evt);
            }
          } else if (kind === 5) {
            for (const evt of publishedEvents) {
              if (evt.kind === 5) cb(evt);
            }
          }
          return () => {};
        }),
      } as any,
      connected: true,
    });
  });

  it("publishes encrypted kind 30078 note and syncs it back decrypted", async () => {
    const { publishAppDataItem, syncAppDataItems } = await import("@/lib/nostr-app-data");
    const note = { id: "note-1", title: "Secret Note", content: "Encrypted body", updatedAt: 1000 };

    const ok = await publishAppDataItem("note", note);
    expect(ok).toBe(true);
    expect(publishedEvents).toHaveLength(1);
    expect(publishedEvents[0].kind).toBe(30078);
    expect(publishedEvents[0].tags).toContainEqual(["d", "post:note:note-1"]);
    expect(publishedEvents[0].tags).toContainEqual(["t", "post-note"]);
    expect(publishedEvents[0].content).not.toContain("Secret Note");

    const synced = await syncAppDataItems<typeof note>("note");
    expect(synced).toHaveLength(1);
    expect(synced[0].title).toBe("Secret Note");
    expect(synced[0].content).toBe("Encrypted body");
  });

  it("publishes kind 5 deletion and excludes deleted task during sync", async () => {
    const { publishAppDataItem, deleteAppDataItem, syncAppDataItems } = await import("@/lib/nostr-app-data");
    const task = { id: "task-1", title: "Buy milk", done: false };

    await publishAppDataItem("task", task);
    const delOk = await deleteAppDataItem("task", "task-1");
    expect(delOk).toBe(true);
    expect(publishedEvents[1].kind).toBe(5);
    expect(publishedEvents[1].tags).toContainEqual(["a", `30078:${pubkey}:post:task:task-1`]);

    const synced = await syncAppDataItems<typeof task>("task");
    expect(synced).toHaveLength(0);
  });
});

describe("Thread grouping & GraphNode unwrapping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetEdgeTargets.mockReturnValue([]);
    mockWalkAncestors.mockReturnValue([]);
  });

  it("groups 1:1 DMs with auto-extracted subjects under the same peer", async () => {
    const { getThreadKey } = await import("@/lib/thread");
    const myPubkey = "a".repeat(64);
    const alice = "b".repeat(64);
    const byId = {
      m1: { id: "m1", pubkey: alice, recipientPubkey: myPubkey, subject: "Hey there", content: "Hey there", tags: [] },
      m2: { id: "m2", pubkey: myPubkey, recipientPubkey: alice, subject: "How are you?", content: "How are you?", tags: [] },
    };
    expect(getThreadKey("m1", byId, myPubkey)).toBe(getThreadKey("m2", byId, myPubkey));
  });

  it("keeps distinct explicit subject threads separate for the same peer", async () => {
    const { getThreadKey } = await import("@/lib/thread");
    const myPubkey = "a".repeat(64);
    const alice = "b".repeat(64);
    const byId = {
      m1: { id: "m1", pubkey: alice, recipientPubkey: myPubkey, subject: "Invoice #1", content: "Body", tags: [["subject", "Invoice #1"]] },
      m2: { id: "m2", pubkey: alice, recipientPubkey: myPubkey, subject: "Project Plan", content: "Body", tags: [["subject", "Project Plan"]] },
    };
    expect(getThreadKey("m1", byId, myPubkey)).not.toBe(getThreadKey("m2", byId, myPubkey));
  });

  it("unwraps GraphNode objects from walkAncestors without duplicating messageId", async () => {
    const { getThreadMessages } = await import("@/lib/thread");
    const m1 = { id: "m1", pubkey: "a".repeat(64), recipientPubkey: "b".repeat(64), content: "First", createdAt: 1000, tags: [] } as any;
    const m2 = { id: "m2", pubkey: "b".repeat(64), recipientPubkey: "a".repeat(64), content: "Reply", createdAt: 2000, tags: [] } as any;
    mockWalkAncestors.mockReturnValueOnce([
      { id: "m2", data: m2 },
      { id: "m1", data: m1 },
    ] as any);

    const thread = getThreadMessages("m2", { m1, m2 });
    expect(thread.map((m) => m.id)).toEqual(["m1"]);
    expect(thread[0].content).toBe("First");
  });
});

describe("Contacts Nostr kind 3 / kind 10000 publishing", () => {
  it("addContact and setStatus publish kind 3 and kind 10000 events", async () => {
    const sk = generateSecretKey();
    const pubkey = getPublicKey(sk);
    const peerPubkey = getPublicKey(generateSecretKey());
    const published: any[] = [];

    useIdentityStore.setState({
      identity: {
        npub: npubEncode(pubkey),
        nsec: nsecEncode(sk),
        pubkey,
        nip05: null,
        nip05Verified: false,
        profile: null,
      },
    });
    useRelaysStore.setState({
      pool: {
        publish: vi.fn(async (evt: any) => {
          published.push(evt);
          return new Map([["wss://relay.ditto.pub", true]]);
        }),
        subscribe: vi.fn(() => () => {}),
      } as any,
      connected: true,
    });

    const { useContactsStore } = await import("@/lib/stores/contacts");
    useContactsStore.setState({ contacts: [] });

    const added = await useContactsStore.getState().addContact(npubEncode(peerPubkey));
    expect(added.pubkey).toBe(peerPubkey);
    await new Promise((r) => setTimeout(r, 20));
    expect(published.some((e) => e.kind === 3 && e.tags.some((t: string[]) => t[0] === "p" && t[1] === peerPubkey))).toBe(true);

    await useContactsStore.getState().setStatus(added.id, "Muted");
    await new Promise((r) => setTimeout(r, 20));
    expect(published.some((e) => e.kind === 10000 && e.tags.some((t: string[]) => t[0] === "p" && t[1] === peerPubkey))).toBe(true);
  });
});
