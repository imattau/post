import { MemoryAdapter } from "@0xx0lostcause0xx0/polypack/persistence";
import type { PersistenceAdapter, PersistenceChanges, PersistedNodeQuery } from "@0xx0lostcause0xx0/polypack/persistence";
import type { SerializedNode, SerializedEdge, IndexDefinition, PersistedSchemaDefinitions } from "@0xx0lostcause0xx0/polypack";

const STORE_NODES = "nodes";
const STORE_EDGES = "edges";
const STORE_VECTORS = "vectors";
const STORE_META = "meta";

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * IndexedDB-backed PersistenceAdapter that keeps a MemoryAdapter hot in RAM
 * for fast graph/vector queries while persisting all mutations to IndexedDB
 * across app restarts in environments without OPFS (e.g. WebKitGTK on http://).
 */
export class IndexedDbAdapter implements PersistenceAdapter {
  private readonly mem = new MemoryAdapter();
  private readonly dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readyPromise: Promise<void> | null = null;

  readonly capabilities = this.mem.capabilities;

  constructor(dbName = "PostDB-Poly") {
    this.dbName = dbName;
  }

  private openDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NODES)) db.createObjectStore(STORE_NODES, { keyPath: "id" });
          if (!db.objectStoreNames.contains(STORE_EDGES)) db.createObjectStore(STORE_EDGES, { keyPath: "id" });
          if (!db.objectStoreNames.contains(STORE_VECTORS)) db.createObjectStore(STORE_VECTORS, { keyPath: "id" });
          if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbPromise;
  }

  private async ensureReady(): Promise<IDBDatabase> {
    const db = await this.openDb();
    if (!this.readyPromise) {
      this.readyPromise = (async () => {
        const tx = db.transaction([STORE_NODES, STORE_EDGES, STORE_VECTORS, STORE_META], "readonly");
        const [nodes, edges, vectors, schema] = await Promise.all([
          reqToPromise(tx.objectStore(STORE_NODES).getAll()) as Promise<SerializedNode[]>,
          reqToPromise(tx.objectStore(STORE_EDGES).getAll()) as Promise<SerializedEdge[]>,
          reqToPromise(tx.objectStore(STORE_VECTORS).getAll()) as Promise<Array<{ id: string; vector: number[] }>>,
          reqToPromise(tx.objectStore(STORE_META).get("schemaDefinitions")) as Promise<PersistedSchemaDefinitions | undefined>,
        ]);
        if (nodes.length > 0) await this.mem.bulkPutNodes(nodes);
        if (edges.length > 0) await this.mem.bulkPutEdges(edges);
        if (vectors.length > 0) await this.mem.bulkPutVectors(vectors);
        if (schema) await this.mem.setSchemaDefinitions(schema);
      })();
    }
    await this.readyPromise;
    return db;
  }

  async getIndexDefinitions(): Promise<IndexDefinition[]> {
    await this.ensureReady();
    return this.mem.getIndexDefinitions();
  }

  async getSchemaDefinitions(): Promise<PersistedSchemaDefinitions> {
    await this.ensureReady();
    return this.mem.getSchemaDefinitions();
  }

  async setSchemaDefinitions(definitions: PersistedSchemaDefinitions): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.setSchemaDefinitions(definitions);
    const tx = db.transaction(STORE_META, "readwrite");
    tx.objectStore(STORE_META).put(definitions, "schemaDefinitions");
    await txDone(tx);
  }

  async applyChanges(changes: PersistenceChanges): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.applyChanges(changes);
    const tx = db.transaction([STORE_NODES, STORE_EDGES, STORE_VECTORS, STORE_META], "readwrite");
    const nodeStore = tx.objectStore(STORE_NODES);
    const edgeStore = tx.objectStore(STORE_EDGES);
    const vecStore = tx.objectStore(STORE_VECTORS);

    for (const n of changes.putNodes) nodeStore.put(n);
    for (const id of changes.deleteNodeIds) nodeStore.delete(id);
    for (const e of changes.putEdges) edgeStore.put(e);
    for (const id of changes.deleteEdgeIds) edgeStore.delete(id);
    for (const v of changes.putVectors) vecStore.put(v);
    for (const id of changes.deleteVectorIds) vecStore.delete(id);
    if (changes.schemaDefinitions) {
      tx.objectStore(STORE_META).put(changes.schemaDefinitions, "schemaDefinitions");
    }
    await txDone(tx);
  }

  async putNode(node: SerializedNode): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.putNode(node);
    const tx = db.transaction(STORE_NODES, "readwrite");
    tx.objectStore(STORE_NODES).put(node);
    await txDone(tx);
  }

  async bulkPutNodes(nodes: SerializedNode[]): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.bulkPutNodes(nodes);
    const tx = db.transaction(STORE_NODES, "readwrite");
    const store = tx.objectStore(STORE_NODES);
    for (const n of nodes) store.put(n);
    await txDone(tx);
  }

  async getNode(id: string): Promise<SerializedNode | undefined> {
    await this.ensureReady();
    return this.mem.getNode(id);
  }

  async getNodes(ids: string[]): Promise<SerializedNode[]> {
    await this.ensureReady();
    return this.mem.getNodes(ids);
  }

  async deleteNode(id: string): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.deleteNode(id);
    const tx = db.transaction(STORE_NODES, "readwrite");
    tx.objectStore(STORE_NODES).delete(id);
    await txDone(tx);
  }

  async bulkDeleteNodes(ids: string[]): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.bulkDeleteNodes(ids);
    const tx = db.transaction(STORE_NODES, "readwrite");
    const store = tx.objectStore(STORE_NODES);
    for (const id of ids) store.delete(id);
    await txDone(tx);
  }

  async allNodeIds(): Promise<string[]> {
    await this.ensureReady();
    return this.mem.allNodeIds();
  }

  async queryNodes(query: PersistedNodeQuery): Promise<SerializedNode[]> {
    await this.ensureReady();
    return this.mem.queryNodes(query);
  }

  async countNodes(query: PersistedNodeQuery): Promise<number> {
    await this.ensureReady();
    return this.mem.countNodes(query);
  }

  async putEdge(edge: SerializedEdge): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.putEdge(edge);
    const tx = db.transaction(STORE_EDGES, "readwrite");
    tx.objectStore(STORE_EDGES).put(edge);
    await txDone(tx);
  }

  async bulkPutEdges(edges: SerializedEdge[]): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.bulkPutEdges(edges);
    const tx = db.transaction(STORE_EDGES, "readwrite");
    const store = tx.objectStore(STORE_EDGES);
    for (const e of edges) store.put(e);
    await txDone(tx);
  }

  async getAllEdges(): Promise<SerializedEdge[]> {
    await this.ensureReady();
    return this.mem.getAllEdges();
  }

  async getEdgesBySources(sources: string[], type?: string): Promise<SerializedEdge[]> {
    await this.ensureReady();
    return this.mem.getEdgesBySources(sources, type);
  }

  async getEdgesByTargets(targets: string[], type?: string): Promise<SerializedEdge[]> {
    await this.ensureReady();
    return this.mem.getEdgesByTargets(targets, type);
  }

  async deleteEdge(id: string): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.deleteEdge(id);
    const tx = db.transaction(STORE_EDGES, "readwrite");
    tx.objectStore(STORE_EDGES).delete(id);
    await txDone(tx);
  }

  async bulkDeleteEdges(ids: string[]): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.bulkDeleteEdges(ids);
    const tx = db.transaction(STORE_EDGES, "readwrite");
    const store = tx.objectStore(STORE_EDGES);
    for (const id of ids) store.delete(id);
    await txDone(tx);
  }

  async putVector(id: string, vector: number[]): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.putVector(id, vector);
    const tx = db.transaction(STORE_VECTORS, "readwrite");
    tx.objectStore(STORE_VECTORS).put({ id, vector });
    await txDone(tx);
  }

  async bulkPutVectors(entries: Array<{ id: string; vector: number[] }>): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.bulkPutVectors(entries);
    const tx = db.transaction(STORE_VECTORS, "readwrite");
    const store = tx.objectStore(STORE_VECTORS);
    for (const entry of entries) store.put(entry);
    await txDone(tx);
  }

  async deleteVector(id: string): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.deleteVector(id);
    const tx = db.transaction(STORE_VECTORS, "readwrite");
    tx.objectStore(STORE_VECTORS).delete(id);
    await txDone(tx);
  }

  async getAllVectors(): Promise<Array<{ id: string; vector: number[] }>> {
    await this.ensureReady();
    return this.mem.getAllVectors();
  }

  async getVectors(ids: string[]): Promise<Array<{ id: string; vector: number[] }>> {
    await this.ensureReady();
    return this.mem.getVectors(ids);
  }

  async clearAll(): Promise<void> {
    const db = await this.ensureReady();
    await this.mem.clearAll();
    const tx = db.transaction([STORE_NODES, STORE_EDGES, STORE_VECTORS, STORE_META], "readwrite");
    tx.objectStore(STORE_NODES).clear();
    tx.objectStore(STORE_EDGES).clear();
    tx.objectStore(STORE_VECTORS).clear();
    tx.objectStore(STORE_META).clear();
    await txDone(tx);
  }

  async close(): Promise<void> {
    await this.mem.close();
    if (this.dbPromise) {
      const db = await this.dbPromise;
      db.close();
      this.dbPromise = null;
      this.readyPromise = null;
    }
  }
}
