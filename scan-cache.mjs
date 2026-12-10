// A content fingerprint keeps renamed files usable and distinguishes matching
// names, sizes and dates. Read at most one chunk of the video into JS at a time.
const chunkSize = 8 * 1024 * 1024;
async function fingerprint(file) {
  const digests = new Uint8Array(Math.ceil(file.size / chunkSize) * 32);
  for (let offset = 0, chunk = 0; offset < file.size; offset += chunkSize, chunk++) {
    const bytes = await file.slice(offset, offset + chunkSize).arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    digests.set(new Uint8Array(hash), chunk * 32);
  }
  const hash = await crypto.subtle.digest('SHA-256', digests);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('pongclip-scans', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('scans', {keyPath: 'key'});
      store.createIndex('saved', 'saved');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Scan storage is busy'));
  });
}

export async function scanWithCache(file, settings, analyze) {
  let db, key, cached;
  try {
    db = await openDatabase();
    // Bump the detector version whenever model or sampling semantics change.
    key = JSON.stringify(['blurball-v1.1', await fingerprint(file), settings.speed, settings.court, settings.table]);
    cached = await new Promise((resolve, reject) => {
      const request = db.transaction('scans').objectStore('scans').get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch {
    db?.close();
    return analyze();
  }

  try {
    if (cached) return {...cached.result, restored: true};
    const result = await analyze();
    // Keep only derived tracking data. Bound the size of each entry and
    // evict the oldest entries in the same transaction as the insertion.
    const points = Object.values(result.tracks).reduce((sum,track) => sum + track.length, 0);
    if (points + result.motion.length <= 120000) {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction('scans', 'readwrite');
        transaction.oncomplete = resolve;
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
        const store = transaction.objectStore('scans');
        store.put({key, saved: Date.now(), result});
        const count = store.count();
        count.onsuccess = () => {
          let excess = count.result - 8;
          if (excess <= 0) return;
          const oldest = store.index('saved').openKeyCursor();
          oldest.onsuccess = () => {
            const cursor = oldest.result;
            if (cursor && excess-- > 0) {
              store.delete(cursor.primaryKey);
              cursor.continue();
            }
          };
        };
      }).catch(() => {}); // Storage pressure must never discard a successful scan.
    }
    return result;
  } finally {
    db.close();
  }
}
