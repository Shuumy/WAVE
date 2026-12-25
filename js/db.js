/**
 * WAVE — IndexedDB Layer
 */
const DB = (() => {
  const DB_NAME = 'wave-db';
  const DB_VERSION = 2;
  let db = null;
  let opening = null;

  function open() {
    if (db) return Promise.resolve();
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        db = req.result;
        db.onversionchange = () => { db.close(); db = null; opening = null; };
        resolve();
      };
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('tracks'))    d.createObjectStore('tracks',    { keyPath: 'id' });
        if (!d.objectStoreNames.contains('audio'))     d.createObjectStore('audio',     { keyPath: 'id' });
        if (!d.objectStoreNames.contains('settings'))  d.createObjectStore('settings',  { keyPath: 'key' });
        if (!d.objectStoreNames.contains('favorites')) d.createObjectStore('favorites', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('ratings'))   d.createObjectStore('ratings',   { keyPath: 'id' });
        if (!d.objectStoreNames.contains('recent'))    d.createObjectStore('recent',    { keyPath: 'id' });
        if (!d.objectStoreNames.contains('playlists')) d.createObjectStore('playlists', { keyPath: 'id' });
      };
    }).catch(error => { opening = null; throw error; });
    return opening;
  }

  function store(name, mode = 'readonly') {
    return db.transaction(name, mode).objectStore(name);
  }

  function getAll(name) {
    return new Promise((res, rej) => {
      const r = store(name).getAll();
      r.onsuccess = () => res(r.result);
      r.onerror   = () => rej(r.error);
    });
  }

  function get(name, key) {
    return new Promise((res, rej) => {
      const r = store(name).get(key);
      r.onsuccess = () => res(r.result);
      r.onerror   = () => rej(r.error);
    });
  }

  function put(name, value) {
    return new Promise((res, rej) => {
      const r = store(name, 'readwrite').put(value);
      r.onsuccess = () => res(r.result);
      r.onerror   = () => rej(r.error);
    });
  }

  function del(name, key) {
    return new Promise((res, rej) => {
      const r = store(name, 'readwrite').delete(key);
      r.onsuccess = () => res();
      r.onerror   = () => rej(r.error);
    });
  }

  async function getUserTracks() {
    const all = await getAll('tracks');
    return all.filter(t => t.userImported).sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0));
  }

  async function saveUserTrack(meta, blob) {
    // Une ligne de bibliothèque ne doit jamais exister sans son audio.
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['tracks', 'audio'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('Import interrompu'));
      try {
        tx.objectStore('tracks').put(meta);
        tx.objectStore('audio').put({ id: meta.id, blob });
      } catch (error) { tx.abort(); reject(error); }
    });
  }

  async function updateUserTrack(id, changes) {
    return mutateTrack(id, track => ({...track,...changes,id}));
  }

  function mutateTrack(id, change) {
    return new Promise((resolve,reject) => {
      const tx = db.transaction('tracks','readwrite');
      const tracks = tx.objectStore('tracks'); let updated = null;
      const request = tracks.get(id);
      request.onsuccess = () => {
        if (!request.result?.userImported) return;
        updated = change(request.result);
        if (updated) tracks.put(updated);
      };
      tx.oncomplete = () => resolve(updated);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Enregistrement interrompu'));
    });
  }

  function queueIdentification(snapshot, unlock = false, audioConsent = false) {
    return mutateTrack(snapshot.id, track => {
      if (['matched','confirmed'].includes(track.identification?.status)) return null;
      if (track.title !== snapshot.title || track.artist !== snapshot.artist || (track.metadataLocked && !unlock)) return null;
      return {...track,metadataLocked:false,
        originalMetadata:track.originalMetadata || {title:track.title,artist:track.artist},
        identification:{status:'pending',attempts:0,nextAttempt:0,manual:true,audioConsent}};
    });
  }

  function saveIdentification(snapshot, identification, match = null) {
    return mutateTrack(snapshot.id, track => {
      // Re-read and compare inside one transaction: late network replies cannot
      // resurrect deleted tracks or overwrite manual edits from another tab.
      if (track.metadataLocked || track.title !== snapshot.title || track.artist !== snapshot.artist) return null;
      const changes = match ? {title:match.title,artist:match.artist} : {};
      return {...track,...changes,identification};
    });
  }

  async function removeUserTrack(id) {
    await del('tracks', id);
    await del('audio', id);
    await del('recent', id);
    await del('favorites', id);
    await del('ratings', id);
    const pls = await getAll('playlists');
    for (const pl of pls) {
      if (pl.trackIds.includes(id)) {
        pl.trackIds = pl.trackIds.filter(tid => tid !== id);
        await put('playlists', pl);
      }
    }
  }

  async function getUserAudioBlob(id) {
    const rec = await get('audio', id);
    return rec ? rec.blob : null;
  }

  async function getSetting(key) {
    const rec = await get('settings', key);
    return rec ? rec.value : null;
  }

  async function setSetting(key, value) {
    await put('settings', { key, value });
  }

  async function isFavorite(id) {
    const rec = await get('favorites', id);
    return !!rec;
  }

  async function toggleFavorite(id) {
    const fav = await isFavorite(id);
    if (fav) { await del('favorites', id); return false; }
    else      { await put('favorites', { id, addedAt: Date.now() }); return true; }
  }

  async function getFavorites() {
    return await getAll('favorites');
  }

  async function addRecent(id) {
    await put('recent', { id, timestamp: Date.now() });
  }

  async function getRecent() {
    const recs = await getAll('recent');
    return recs.sort((a, b) => b.timestamp - a.timestamp);
  }

  function normalizeRating(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0.5 || number > 5 || !Number.isInteger(number * 2)) {
      throw new TypeError('La note doit être comprise entre 0,5 et 5 par pas de 0,5.');
    }
    return number;
  }

  async function getRating(id) {
    const rec = await get('ratings', id);
    return rec ? rec.value : null;
  }

  async function setRating(id, value) {
    if (!id || typeof id !== 'string') throw new TypeError('Identifiant de morceau invalide.');
    const normalized = normalizeRating(value);
    const previous = await get('ratings', id);
    const now = Date.now();
    await put('ratings', {
      id,
      value: normalized,
      ratedAt: previous ? previous.ratedAt : now,
      updatedAt: now,
    });
    return normalized;
  }

  async function removeRating(id) {
    await del('ratings', id);
  }

  async function getRatings() {
    return await getAll('ratings');
  }

  const PLAYLIST_COLORS = ['#e94560','#7b2ff7','#00b4d8','#ff9800','#4caf50','#ff5722','#9c27b0','#3f51b5','#00e676','#f44336'];

  async function getPlaylists() {
    return await getAll('playlists');
  }

  async function getPlaylist(id) {
    return await get('playlists', id);
  }

  async function createPlaylist(name) {
    const pl = {
      id: 'pl-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      name,
      trackIds: [],
      coverColor: PLAYLIST_COLORS[Math.floor(Math.random() * PLAYLIST_COLORS.length)],
      coverImage: null,
      createdAt: Date.now(),
    };
    await put('playlists', pl);
    return pl;
  }

  async function updatePlaylist(pl) {
    await put('playlists', pl);
  }

  async function deletePlaylist(id) {
    await del('playlists', id);
  }

  async function addTrackToPlaylist(plId, trackId) {
    const pl = await getPlaylist(plId);
    if (!pl) return;
    if (!pl.trackIds.includes(trackId)) {
      pl.trackIds.push(trackId);
      await put('playlists', pl);
    }
  }

  async function removeTrackFromPlaylist(plId, trackId) {
    const pl = await getPlaylist(plId);
    if (!pl) return;
    pl.trackIds = pl.trackIds.filter(id => id !== trackId);
    await put('playlists', pl);
  }

  return {
    open,
    getUserTracks,
    getTrack:id => get('tracks', id),
    saveUserTrack,
    updateUserTrack,
    saveIdentification,
    queueIdentification,
    removeUserTrack,
    getUserAudioBlob,
    getSetting,
    setSetting,
    isFavorite,
    toggleFavorite,
    getFavorites,
    addRecent,
    getRecent,
    getRating,
    setRating,
    removeRating,
    getRatings,
    getPlaylists,
    getPlaylist,
    createPlaylist,
    updatePlaylist,
    deletePlaylist,
    addTrackToPlaylist,
    removeTrackFromPlaylist,
  };
})();
