/** IndexedDB primitives. Database names and store schemas belong to the caller. */
export interface DatabaseOptions {
  name: string;
  version: number;
  stores: readonly string[];
  onBlocked?: (error: Error) => void;
}

export interface Database {
  get<T>(store: string, key: IDBValidKey): Promise<T | undefined>;
  getAll<T>(store: string): Promise<T[]>;
  put(store: string, key: IDBValidKey, value: unknown): Promise<IDBValidKey>;
  delete(store: string, key: IDBValidKey): Promise<void>;
  /** Queue requests synchronously or from IDB callbacks; do not await unrelated work. */
  transaction<T = void>(
    stores: string | string[],
    mode: IDBTransactionMode,
    run: (transaction: IDBTransaction, setResult: (value: T) => void) => void,
  ): Promise<T>;
  close(): void;
}

export function createDatabase(options: DatabaseOptions): Database {
  let pending: Promise<IDBDatabase> | undefined;
  let connection: IDBDatabase | undefined;
  let generation = 0;

  function open(): Promise<IDBDatabase> {
    if (pending) return pending;
    const openingGeneration = generation;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(options.name, options.version);
      let failed = false;
      const fail = (error: unknown) => {
        failed = true;
        reject(error);
      };
      request.onupgradeneeded = () => {
        if (failed || openingGeneration !== generation) {
          request.transaction?.abort();
          return;
        }
        for (const store of options.stores) {
          if (!request.result.objectStoreNames.contains(store)) {
            request.result.createObjectStore(store);
          }
        }
      };
      request.onblocked = () => {
        const error = new Error(`IndexedDB "${options.name}" is blocked by another open connection. Close other tabs and retry.`);
        fail(error);
        options.onBlocked?.(error);
      };
      request.onerror = () => fail(request.error ?? new Error(`Cannot open IndexedDB "${options.name}".`));
      request.onsuccess = () => {
        const db = request.result;
        if (failed || openingGeneration !== generation) {
          db.close();
          fail(new Error(`IndexedDB "${options.name}" was closed while opening.`));
          return;
        }
        connection = db;
        db.onversionchange = () => {
          db.close();
          if (connection === db) {
            connection = undefined;
            pending = undefined;
            generation++;
          }
        };
        db.onclose = () => {
          if (connection === db) {
            connection = undefined;
            pending = undefined;
            generation++;
          }
        };
        resolve(db);
      };
    });
    const retryable = opening.catch((error: unknown) => {
      if (pending === retryable) pending = undefined;
      throw error;
    });
    pending = retryable;
    return retryable;
  }

  async function transaction<T = void>(
    stores: string | string[],
    mode: IDBTransactionMode,
    run: (transaction: IDBTransaction, setResult: (value: T) => void) => void,
  ): Promise<T> {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result: T;
      let failure: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('IndexedDB transaction aborted.'));
      tx.onerror = (event) => {
        failure = tx.error ?? (event.target as IDBRequest | null)?.error ?? new Error('IndexedDB transaction failed.');
        try { tx.abort(); } catch { /* The transaction may already have aborted. */ }
        reject(failure);
      };
      try {
        run(tx, (value) => { result = value; });
      } catch (error) {
        failure = error;
        try { tx.abort(); } catch { /* Preserve the original error. */ }
        reject(error);
      }
    });
  }

  function request<T>(
    store: string,
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    return transaction<T>(store, mode, (tx, setResult) => {
      const result = run(tx.objectStore(store));
      result.onsuccess = () => setResult(result.result);
    });
  }

  return {
    get: <T>(store: string, key: IDBValidKey) =>
      request<T | undefined>(store, 'readonly', (s) => s.get(key)),
    getAll: <T>(store: string) => request<T[]>(store, 'readonly', (s) => s.getAll()),
    put: (store, key, value) => request(store, 'readwrite', (s) => s.put(value, key)),
    delete: async (store, key) => { await request(store, 'readwrite', (s) => s.delete(key)); },
    transaction,
    close: () => {
      generation++;
      connection?.close();
      connection = undefined;
      pending = undefined;
    },
  };
}
