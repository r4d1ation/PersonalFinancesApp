// Lagring i telefonens browser (IndexedDB). Intet sendes til en server.
const DB = (() => {
  const NAVN = 'okonomi';
  const VERSION = 1;
  const STORES = {
    kategorier: 'id',
    poster: 'id',
    beholdninger: 'id',
    snapshots: 'dato',
    indstillinger: 'noegle',
  };
  let db;

  function aabn() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(NAVN, VERSION);
      req.onupgradeneeded = () => {
        for (const [navn, noegle] of Object.entries(STORES)) {
          if (!req.result.objectStoreNames.contains(navn)) {
            req.result.createObjectStore(navn, { keyPath: noegle });
          }
        }
      };
      req.onsuccess = () => { db = req.result; resolve(); };
      req.onerror = () => reject(req.error);
    });
  }

  function koer(store, mode, fn) {
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  return {
    STORES: Object.keys(STORES),
    aabn,
    hentAlle: (store) => koer(store, 'readonly', (os) => os.getAll()),
    gem: (store, obj) => koer(store, 'readwrite', (os) => os.put(obj)),
    gemMange: (store, liste) => koer(store, 'readwrite', (os) => { liste.forEach((o) => os.put(o)); }),
    slet: (store, id) => koer(store, 'readwrite', (os) => os.delete(id)),
    sletMange: (store, ids) => koer(store, 'readwrite', (os) => { ids.forEach((id) => os.delete(id)); }),
    toem: (store) => koer(store, 'readwrite', (os) => os.clear()),
  };
})();
