/**
 * IndexedDB storage layer for Waraqa Scan with graceful fallback to memory/localStorage.
 */
const DB_NAME = 'waraqa_scan_db';
const DB_VERSION = 1;
const STORE_NAME = 'documents';

let dbPromise = null;
const memoryStore = new Map();

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export function generateId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function getAllDocs() {
  const db = await openDB();
  if (!db) {
    return Array.from(memoryStore.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const docs = (req.result || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(docs);
      };
      req.onerror = () => resolve(Array.from(memoryStore.values()));
    } catch {
      resolve(Array.from(memoryStore.values()));
    }
  });
}

export async function getDoc(id) {
  const db = await openDB();
  if (!db) return memoryStore.get(id) || null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(memoryStore.get(id) || null);
    } catch {
      resolve(memoryStore.get(id) || null);
    }
  });
}

export async function saveDoc(doc) {
  doc.updatedAt = Date.now();
  if (!doc.createdAt) doc.createdAt = doc.updatedAt;
  memoryStore.set(doc.id, structuredClone ? structuredClone(doc) : JSON.parse(JSON.stringify(doc)));

  const db = await openDB();
  if (!db) return doc;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(doc);
      tx.oncomplete = () => resolve(doc);
      tx.onerror = () => resolve(doc);
    } catch {
      resolve(doc);
    }
  });
}

export async function deleteDoc(id) {
  memoryStore.delete(id);
  const db = await openDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function renameDoc(id, newName) {
  const doc = await getDoc(id);
  if (!doc) return null;
  doc.name = newName.trim() || doc.name;
  return saveDoc(doc);
}
