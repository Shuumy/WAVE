/**
 * Audio Player Engine
 */
const Player = (() => {
  const audio = new Audio();
  audio.playsInline = true;
  audio.setAttribute('playsinline', '');
  audio.preload = 'auto';

  const hasMediaSession = 'mediaSession' in navigator && 'MediaMetadata' in window;
  const nativeBridge = window.WaveAndroid || null;
  const hasNativeBridge = Boolean(
    nativeBridge &&
    typeof nativeBridge.updateMetadata === 'function' &&
    typeof nativeBridge.updatePlayback === 'function'
  );
  const fallbackArtwork = new URL('./assets/icons/icon-512-v2.png', window.location.href).href;

  let currentTrack = null;
  let originalOrder = [];
  let queue = [];
  let queueIndex = -1;
  let isPlaying = false;
  let shuffle = false;
  let repeat = 'none';
  let audioUnlocked = false;
  let audioCtx = null;
  let nativeLastPositionSync = 0;
  const listeners = {};

  function unlockAudio() {
    if (audioUnlocked) return;
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const buffer = audioCtx.createBuffer(1, 1, 22050);
    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(audioCtx.destination);
    source.start(0);
    audioCtx.resume().then(() => { audioUnlocked = true; });
    // Never call play().then(pause) on the shared element. A pending
    // play promise with no source can complete on the first real song.
    document.removeEventListener('touchstart', unlockAudio, true);
    document.removeEventListener('click', unlockAudio, true);
  }

  async function ensureAudioContextActive() {
    if (audioCtx && audioCtx.state === 'suspended') {
      try { await audioCtx.resume(); } catch (_) {}
    }
  }

  function callNative(method, payload) {
    if (!hasNativeBridge) return;
    try { nativeBridge[method](JSON.stringify(payload)); } catch (_) {}
  }

  function nativeArtwork(track) {
    const cover = typeof track?.coverArt === 'string' ? track.coverArt.trim() : '';
    if (/^https:\/\//i.test(cover)) return cover;
    if (/^data:image\//i.test(cover) && cover.length <= 3_000_000) return cover;
    return '';
  }

  function updateNativeMetadata(track) {
    callNative('updateMetadata', {
      title: track?.title || 'WAVE',
      artist: track?.artist || 'Lecture audio',
      album: track?.album || 'WAVE',
      artwork: nativeArtwork(track),
    });
  }

  function updateNativePlayback(force = false) {
    if (!hasNativeBridge) return;
    const now = Date.now();
    if (!force && now - nativeLastPositionSync < 5000) return;
    nativeLastPositionSync = now;
    callNative('updatePlayback', {
      playing: isPlaying,
      positionMs: Number.isFinite(audio.currentTime) ? Math.round(audio.currentTime * 1000) : 0,
      durationMs: Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0,
    });
  }

  function clearNativePlayback() {
    if (!hasNativeBridge || typeof nativeBridge.clearPlayback !== 'function') return;
    try { nativeBridge.clearPlayback(); } catch (_) {}
  }

  function setMediaPlaybackState(state) {
    if (!hasMediaSession) return;
    try { navigator.mediaSession.playbackState = state; } catch (_) {}
  }

  function mediaArtwork(track) {
    const artwork = [];
    const cover = typeof track?.coverArt === 'string' ? track.coverArt.trim() : '';
    if (/^(https?:|blob:|data:image\/)/i.test(cover)) artwork.push({ src: cover });
    if (cover !== fallbackArtwork) {
      artwork.push({ src: fallbackArtwork, sizes: '512x512', type: 'image/png' });
    }
    return artwork;
  }

  function updateMediaMetadata(track) {
    if (!hasMediaSession) return;
    const metadata = {
      title: track?.title || 'WAVE',
      artist: track?.artist || 'Lecture audio',
      album: track?.album || 'WAVE',
      artwork: mediaArtwork(track),
    };
    try {
      navigator.mediaSession.metadata = new MediaMetadata(metadata);
    } catch (_) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          ...metadata,
          artwork: [{ src: fallbackArtwork, sizes: '512x512', type: 'image/png' }],
        });
      } catch (_) {}
    }
  }

  function updateMediaPosition() {
    if (!hasMediaSession || typeof navigator.mediaSession.setPositionState !== 'function') return;
    const duration = audio.duration;
    const position = audio.currentTime;
    const playbackRate = audio.playbackRate || 1;
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate,
        position: Math.min(Math.max(position, 0), duration),
      });
    } catch (_) {}
  }

  function registerMediaAction(action, handler) {
    if (!hasMediaSession) return;
    try { navigator.mediaSession.setActionHandler(action, handler); } catch (_) {}
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') ensureAudioContextActive();
  });
  document.addEventListener('touchstart', unlockAudio, true);
  document.addEventListener('click', unlockAudio, true);

  audio.addEventListener('timeupdate', () => {
    emit('timeupdate', { currentTime: audio.currentTime, duration: audio.duration || 0 });
    updateMediaPosition();
    updateNativePlayback(false);
  });
  audio.addEventListener('durationchange', () => {
    updateMediaPosition();
    updateNativePlayback(true);
  });
  audio.addEventListener('ratechange', () => {
    updateMediaPosition();
    updateNativePlayback(true);
  });
  audio.addEventListener('seeked', () => {
    updateMediaPosition();
    updateNativePlayback(true);
  });

  audio.addEventListener('ended', () => {
    if (repeat === 'one') {
      audio.currentTime = 0;
      audio.play();
    } else {
      next();
    }
  });

  audio.addEventListener('play', () => {
    isPlaying = true;
    setMediaPlaybackState('playing');
    updateMediaPosition();
    updateNativePlayback(true);
    emit('statechange', { playing: true });
  });
  audio.addEventListener('pause', () => {
    isPlaying = false;
    setMediaPlaybackState('paused');
    updateMediaPosition();
    updateNativePlayback(true);
    emit('statechange', { playing: false });
  });
  audio.addEventListener('error', event => {
    console.error('Audio error:', event);
    setMediaPlaybackState('none');
    clearNativePlayback();
    if (!pendingId && currentTrack && audio.error) {
      isPlaying=false;
      emit('statechange',{playing:false});
      emit('error',{message:'Erreur de lecture audio',track:currentTrack});
    }
  });

  function on(event, callback) {
    if (!listeners[event]) listeners[event] = [];
    listeners[event].push(callback);
  }

  function emit(event, data) {
    if (listeners[event]) listeners[event].forEach(callback => callback(data));
  }

  // Ignore late reads: the last selection owns the source and its metadata.
  let requestId = 0, pendingId = null;
  async function play(track, startAt = 0) {
    const request = ++requestId;
    pendingId = track?.id ?? null;
    try {
      if (track) {
        const blob = await DB.getUserAudioBlob(track.id);
        if (request !== requestId) return false;
        if (!blob) throw new Error('Fichier audio introuvable');
        const src = URL.createObjectURL(blob);
        const old = audio.src;
        audio.src = src;
        if (Number.isFinite(startAt) && startAt > 0) audio.currentTime = startAt;
        if (old?.startsWith('blob:')) URL.revokeObjectURL(old);
        currentTrack = track;
        updateMediaMetadata(track);
        updateNativeMetadata(track);
        emit('trackchange', track);
      }
      await ensureAudioContextActive();
      if (request !== requestId) return false;
      await audio.play();
      if (request !== requestId) return false;
      if (track) DB.addRecent(track.id).catch(() => {});
      return true;
    } catch (err) {
      if (request === requestId) {
        queueIndex=queue.findIndex(t=>t.id===currentTrack?.id);
        emit('error', {message:err.message==='Fichier audio introuvable'?err.message:'Impossible de lire ce morceau',track});
      }
      return false;
    } finally {
      if (request === requestId) pendingId = null;
    }
  }

  function discard(id) {
    if (pendingId === id) { requestId++; pendingId = null; }
    originalOrder = originalOrder.filter(t => t.id !== id);
    queue = queue.filter(t => t.id !== id);
    queueIndex = queue.findIndex(t => t.id === (pendingId || currentTrack?.id));
    if (currentTrack?.id !== id) return;
    audio.pause();
    const old = audio.src;
    audio.removeAttribute('src'); audio.load();
    if (old?.startsWith('blob:')) URL.revokeObjectURL(old);
    currentTrack = null;
    updateMediaMetadata(null);
    clearNativePlayback();
    emit('cleared');
  }

  async function playExternal(url) {
    requestId++; pendingId = null;
    if (audio.src && audio.src.startsWith('blob:')) {
      try { URL.revokeObjectURL(audio.src); } catch (_) {}
    }
    currentTrack = null;
    audio.src = url;
    audio.load();
    updateMediaMetadata(null);
    updateNativeMetadata(null);
    await ensureAudioContextActive();
    try {
      await audio.play();
      return true;
    } catch (error) {
      console.error('playExternal failed:', error);
      emit('error', { message: 'Erreur de lecture audio' });
      return false;
    }
  }

  function pause() { requestId++; pendingId = null; audio.pause(); }

  async function togglePlay() {
    if (isPlaying) {
      pause();
      return;
    }
    if (audio.src) {
      await ensureAudioContextActive();
      audio.play().catch(error => {
        console.error('Resume failed:', error);
        emit('error', { message: 'Impossible de reprendre la lecture' });
      });
    }
  }

  function seek(fraction) {
    if (audio.duration) audio.currentTime = fraction * audio.duration;
  }

  function seekRelative(seconds) {
    if (audio.duration) {
      audio.currentTime = Math.max(0, Math.min(audio.duration, audio.currentTime + seconds));
    }
  }

  function setVolume(volume) {
    audio.volume = Math.max(0, Math.min(1, volume));
    emit('volumechange', { volume: audio.volume });
  }

  function getVolume() { return audio.volume; }
  // Randomise once, so the queue, skip and previous always agree.
  function setQueue(tracks, startIndex = 0) {
    originalOrder = [...tracks];
    queue = [...tracks];
    queueIndex = queue.length ? Math.max(0, Math.min(startIndex, queue.length - 1)) : -1;
    if (shuffle && queue.length) {
      [queue[0], queue[queueIndex]] = [queue[queueIndex], queue[0]];
      queueIndex = 0;
      for (let i = queue.length - 1; i > 1; i--) {
        const j = 1 + Math.floor(Math.random() * i);
        [queue[i], queue[j]] = [queue[j], queue[i]];
      }
    }
    emit('queuechange');
  }

  function upcoming() { return queue.slice(queueIndex + 1); }
  function choose(id) {
    const index = queue.findIndex(track => track.id === id);
    if (index < 0) return;
    queueIndex = index;
    return play(queue[index]);
  }

  function next() {
    if (!queue.length) return;
    if (queueIndex + 1 < queue.length) queueIndex++;
    else if (repeat === 'all') queueIndex = 0;
    else { pause(); return; }
    return play(queue[queueIndex]);
  }

  function prev() {
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    if (queue.length === 0) return;
    queueIndex--;
    if (queueIndex < 0) queueIndex = repeat === 'all' ? queue.length - 1 : 0;
    return play(queue[queueIndex]);
  }

  function toggleShuffle() {
    shuffle = !shuffle;
    const id = pendingId || currentTrack?.id;
    setQueue(originalOrder,originalOrder.findIndex(t => t.id === id));
    emit('shufflechange', { shuffle });
    return shuffle;
  }

  function toggleRepeat() {
    const modes = ['none', 'all', 'one'];
    const index = (modes.indexOf(repeat) + 1) % modes.length;
    repeat = modes[index];
    emit('repeatchange', { repeat });
    return repeat;
  }

  function getCurrentTrack() { return currentTrack; }
  function getIsPlaying() { return isPlaying; }

  registerMediaAction('play', () => play());
  registerMediaAction('pause', pause);
  registerMediaAction('previoustrack', prev);
  registerMediaAction('nexttrack', next);
  registerMediaAction('seekbackward', details => seekRelative(-(details.seekOffset || 10)));
  registerMediaAction('seekforward', details => seekRelative(details.seekOffset || 10));
  registerMediaAction('seekto', details => {
    if (!Number.isFinite(details.seekTime) || !audio.duration) return;
    const position = Math.max(0, Math.min(audio.duration, details.seekTime));
    if (details.fastSeek && typeof audio.fastSeek === 'function') audio.fastSeek(position);
    else audio.currentTime = position;
  });
  registerMediaAction('stop', () => {
    pause();
    audio.currentTime = 0;
  });

  window.WAVE_NATIVE_MEDIA_COMMAND = async (action, value = 0) => {
    switch (action) {
      case 'play':
        await play();
        break;
      case 'pause':
        pause();
        break;
      case 'previous':
        prev();
        break;
      case 'next':
        next();
        break;
      case 'seekbackward':
        seekRelative(-Math.max(1, Number(value) || 10));
        break;
      case 'seekforward':
        seekRelative(Math.max(1, Number(value) || 10));
        break;
      case 'seekto':
        if (audio.duration && Number.isFinite(Number(value))) {
          audio.currentTime = Math.max(0, Math.min(audio.duration, Number(value)));
        }
        break;
      case 'stop':
        pause();
        audio.currentTime = 0;
        setMediaPlaybackState('none');
        clearNativePlayback();
        break;
    }
  };

  return {
    on,
    play,
    pause,
    playExternal,
    togglePlay,
    seek,
    seekRelative,
    setVolume,
    getVolume,
    setQueue, upcoming, choose,
    position: () => ({currentTime:audio.currentTime, duration:audio.duration || 0}),
    updateMediaMetadata,
    next,
    prev,
    toggleShuffle,
    toggleRepeat,
    discard,
    getCurrentTrack,
    getIsPlaying,
  };
})();
