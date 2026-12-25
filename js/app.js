/**
 * WAVE — Main Application
 * SÉCURITÉ : XSS échappé, URLs sanitisées, tailles limitées, types validés.
 */
(async () => {
  // Safari iOS peut signaler une hauteur dvh réduite pour une web app installée.
  if (navigator.standalone === true) document.documentElement.classList.add('ios-standalone');
  await DB.open();
  await WaveI18n.init(DB);

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  // ═══════════════════════════════════════════════════
  // HELPERS SÉCURITÉ
  // ═══════════════════════════════════════════════════

  /**
   * Échappe toutes les données utilisateur avant injection dans le DOM.
   * Couvre les contextes texte ET attribut HTML (échappe ", ', <, >, &).
   */
  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Valide les URLs externes utilisées dans src/href.
   * Bloque javascript:, data: arbitraires, et tout protocole non autorisé.
   */
  function sanitizeURL(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      const u = new URL(url);
      if (!['https:', 'data:', 'blob:'].includes(u.protocol)) return '';
      // Bloquer les data: URLs autres qu'image (pour les thumbnails externes)
      if (u.protocol === 'data:' && !url.startsWith('data:image/')) return '';
      return url;
    } catch {
      return '';
    }
  }

  /**
   * Valide qu'un nom de playlist ne contient pas de caractères de contrôle.
   * Retourne le nom nettoyé ou null si invalide.
   */
  function validatePlaylistName(name) {
    if (!name || typeof name !== 'string') return null;
    const trimmed = name.trim().replace(/[\x00-\x1F\x7F]/g, '');
    if (trimmed.length === 0 || trimmed.length > 100) return null;
    return trimmed;
  }

  // ═══════════════════════════════════════════════════
  // LIMITES DE SÉCURITÉ
  // ═══════════════════════════════════════════════════
  const MAX_AUDIO_SIZE  = 500 * 1024 * 1024; // 500 Mo par fichier audio
  const MAX_IMAGE_SIZE  =   5 * 1024 * 1024; // 5 Mo pour les images (cover/profil)
  const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

  // ═══════════════════════════════════════════════════
  // REFS DOM
  // ═══════════════════════════════════════════════════
  const navBtns           = $$('.nav-btn');
  const views             = $$('.view');
  const playerTitle       = $('#playerTitle');
  const playerArtist      = $('#playerArtist');
  const playerArtwork     = $('#playerArtwork');
  const playerFavorite    = $('#playerFavorite');
  const btnPlay           = $('#btnPlay');
  const btnPrev           = $('#btnPrev');
  const btnNext           = $('#btnNext');
  const btnSkipBack       = $('#btnSkipBack');
  const btnSkipFwd        = $('#btnSkipFwd');
  const btnShuffle        = $('#btnShuffle');
  const btnRepeat         = $('#btnRepeat');
  const volumeBar         = $('#volumeBar');
  const volumeFill        = $('#volumeFill');
  const btnVolume         = $('#btnVolume');
  const toast             = $('#toast');
  const toastMessage      = $('#toastMessage');
  const profileAvatar     = $('#profileAvatar');
  const profileInput      = $('#profileInput');
  const playlistModal         = $('#playlistModal');
  const playlistModalBody     = $('#playlistModalBody');
  const closePlaylistModal    = $('#closePlaylistModal');
  const createPlaylistBtn     = $('#createPlaylistBtn');
  const playlistSearchModal       = $('#playlistSearchModal');
  const playlistSearchInput       = $('#playlistSearchInput');
  const playlistSearchResults     = $('#playlistSearchResults');
  const closePlaylistSearchModal  = $('#closePlaylistSearchModal');
  const playlistCoverInput    = $('#playlistCoverInput');
  const confirmModal          = $('#confirmModal');
  const confirmMessage        = $('#confirmMessage');
  const confirmYes            = $('#confirmYes');
  const confirmNo             = $('#confirmNo');

  let userTracks = [];
  let currentPlaylistView = null;
  let librarySort = { key: 'title', dir: 'asc' };
  let librarySearchQuery = '';
  let playlistSort = { key: 'default', dir: 'asc' };
  let cleanupPlaylistCoverAction = null;
  let cleanupPlaylistScroll = null;
  let cleanupPlaylistSwipe = null;
  let playlistGridScroll = 0;
  let playlistGridFrame = null;
  const viewScrollPositions = new Map();
  let libraryCustomOrder = (await DB.getSetting('libraryCustomOrder')) || [];
  if (!Array.isArray(libraryCustomOrder)) libraryCustomOrder = [];
  let shuffleActive = false;
  let repeatMode = 'none';

  // ===== Confirm Dialog =====
  let cancelConfirmation = null;
  function showConfirm(message, {label='Supprimer', destructive=true} = {}) {
    cancelConfirmation?.();
    return new Promise((resolve) => {
      // Utilise textContent pour éviter toute injection dans le message de confirmation
      confirmMessage.textContent = message;
      confirmYes.textContent = label;
      confirmYes.classList.toggle('confirm-action',!destructive);
      WaveMotion.open(confirmModal);
      const cleanup = (result) => {
        WaveMotion.close(confirmModal);
        confirmYes.onclick = null;
        confirmNo.onclick  = null;
        cancelConfirmation = null;
        resolve(result);
      };
      confirmYes.onclick = () => cleanup(true);
      confirmNo.onclick  = () => cleanup(false);
      cancelConfirmation = () => cleanup(false);
    });
  }
  confirmModal.addEventListener('click', (e) => {
    if (e.target === confirmModal) cancelConfirmation?.();
  });
  confirmModal.addEventListener('keydown',e=>{if(e.key==='Escape')cancelConfirmation?.();});

  function formatTotalDuration(s) {
    if (!s || s <= 0) return '0 min';
    if (s < 60) return formatDuration(s);
    if (WaveI18n.locale !== 'fr') {
      const unit=(unit,n)=>new Intl.NumberFormat(WaveI18n.locale,{style:'unit',unit,unitDisplay:'short'}).format(n);
      const hours=Math.floor(s/3600),minutes=Math.floor(s%3600/60);
      return (hours?unit('hour',hours)+' ':'')+unit('minute',minutes);
    }
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h} h ${m} min` : `${m} min`;
  }

  let tracksById = new Map(), favoriteIds = new Set();
  async function loadUserTracks() {
    const [tracks, favorites] = await Promise.all([DB.getUserTracks(), DB.getFavorites()]);
    userTracks = tracks;
    tracksById = new Map(tracks.map(track => [track.id, track]));
    favoriteIds = new Set(favorites.map(favorite => favorite.id));
  }
  function rememberTrack(track) {
    userTracks.push(track);
    tracksById.set(track.id, track);
  }
  const getAllTracks = () => [...userTracks];
  const findTrack = id => tracksById.get(id);
  async function toggleFavorite(id) {
    const active = await DB.toggleFavorite(id);
    if (active) favoriteIds.add(id); else favoriteIds.delete(id);
    const update=(btn,cls)=>{
      btn.classList.toggle(cls,active);
      btn.querySelector('svg').setAttribute('fill',active?'currentColor':'none');
      btn.setAttribute('aria-label',active?'Retirer des favoris':'Ajouter aux favoris');
    };
    $$(`.track-item[data-track-id="${CSS.escape(id)}"] .fav-btn`).forEach(btn=>update(btn,'fav-active'));
    if (Player.getCurrentTrack()?.id===id) {
      update(playerFavorite,'active'); update(nowPlayingFav,'active');
    }
    if (!active && $('#viewLibrary').classList.contains('active') && $('[data-tab=favorites]').classList.contains('active')) refreshLibraryView();
    return active;
  }
  async function favoriteAction(id) {
    showToast(await toggleFavorite(id) ? 'Ajouté aux favoris' : 'Retiré des favoris');
  }

  // ===== Shuffle Play =====
  function shufflePlay(tracks) {
    if (!tracks || !tracks.length) { showToast('Aucun morceau à lire'); return; }
    if (ytMode) exitYTMode();
    if (!shuffleActive) {
      shuffleActive = Player.toggleShuffle();
      btnShuffle.classList.toggle('active', shuffleActive);
      npBtnShuffle.classList.toggle('active', shuffleActive);
    }
    const idx = Math.floor(Math.random() * tracks.length);
    Player.setQueue(tracks, idx);
    Player.play(tracks[idx]);
    showToast('Lecture aléatoire');
  }

  // ===== Navigation =====
  WaveMobile.preventZoom(document);
  const tabTap = WaveMobile.tabTap();
  let scrollToTopView = null;
  const scrollPageTop = () => $('.main-content').scrollTo({top:0,
    behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  navBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      if(tabTap(btn.dataset.view)) {
        viewScrollPositions.set(btn.dataset.view,0);
        if(btn.classList.contains('active')) scrollPageTop();
        else scrollToTopView=btn.dataset.view;
        return;
      }
      if (btn.classList.contains('active')) return;
      const scroller = $('.main-content');
      WaveMotion.navigate(scroller, async () => {
        const previous = $('.nav-btn.active')?.dataset.view;
        if (previous) viewScrollPositions.set(previous, scroller.scrollTop);
        navBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        views.forEach(v => v.classList.remove('active'));
        $(`#view${btn.dataset.view.charAt(0).toUpperCase() + btn.dataset.view.slice(1)}`).classList.add('active');
        currentPlaylistView = null;
        cleanupPlaylistCoverAction?.();
        cleanupPlaylistScroll?.(); cleanupPlaylistSwipe?.();
        scroller.classList.remove('playlist-open');
        setTheme(document.documentElement.dataset.theme || 'dark');
        if (btn.dataset.view === 'library') await refreshLibraryView();
        if (btn.dataset.view === 'home') await refreshHomeView();
        if (btn.dataset.view === 'import') refreshImportView();
        if (btn.dataset.view === 'search' && !$('#localSearch').hidden) await renderLocal();
        if(scrollToTopView===btn.dataset.view) {
          scroller.scrollTop=0;scrollToTopView=null;
        } else scroller.scrollTop = viewScrollPositions.get(btn.dataset.view) || 0;
      });
    });
  });

  // ===== Toast =====
  let toastTimer, hideTimer;
  const retryToast=$('#toastRetry');
  function showToast(msg,retry=null) {
    clearTimeout(toastTimer);
    clearTimeout(hideTimer);
    retryToast.hidden=!retry;
    retryToast.onclick=retry ? ()=>{ showToast(''); retry(); } : null;
    if (!msg) { toast.hidden=true; toast.classList.remove('show'); return; }
    toastMessage.textContent=WaveI18n.t(msg);
    toast.hidden=false;
    toast.classList.add('show');
    toastTimer=setTimeout(()=>{
      toast.classList.remove('show');
      hideTimer=setTimeout(()=>{toast.hidden=true;},300);
    },retry?8500:2700);
  }

  // ===== Settings =====
  const settingsBtn     = $('#settingsBtn');
  const settingsOverlay = $('#settingsOverlay');
  const closeSettingsBtn= $('#closeSettingsBtn');
  const settingsMain = $('#settingsMain');
  const settingsPanel = $('#settingsPanel');
  const settingsPanelTitle = $('#settingsPanelTitle');
  const settingsPanelContent = $('#settingsPanelContent');
  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('wave.theme',theme); } catch {}
    if (!$('.main-content')?.classList.contains('playlist-open')) {
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f8f8fa' : '#0e0f12');
    }
    $$('.settings-theme-choice[data-theme]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.theme === theme)));
  }
  setTheme((await DB.getSetting('theme')) === 'light' ? 'light' : 'dark');
  document.documentElement.dataset.type = await DB.getSetting('typeSize') === 'large' ? 'large' : 'normal';
  settingsBtn.addEventListener('click', () => {
    settingsMain.hidden = false; settingsPanel.hidden = true;
    WaveMotion.open(settingsOverlay);
  });
  closeSettingsBtn.addEventListener('click', () => { WaveMotion.close(settingsOverlay); });
  settingsOverlay.addEventListener('click', (e) => { if (e.target === settingsOverlay) WaveMotion.close(settingsOverlay); });
  $('#settingsBack').addEventListener('click', () => { settingsPanel.hidden = true; settingsMain.hidden = false; WaveMotion.enter(settingsMain, -1); });
  $$('.settings-entry').forEach(entry => entry.addEventListener('click', () => {
    const panel = entry.dataset.settingsPanel;
    settingsPanelTitle.textContent = {account:'Compte',appearance:'Affichage',languages:'Langues',legal:'Mentions légales'}[panel];
    settingsPanelContent.innerHTML = '';
    if (panel === 'appearance') {
      for (const [theme, label] of [['light','Jour (clair)'], ['dark','Nuit (sombre)']]) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'settings-theme-choice';
        button.dataset.theme = theme; button.textContent = label;
        button.addEventListener('click', async () => { setTheme(theme); await DB.setSetting('theme', theme); });
        settingsPanelContent.appendChild(button);
      }
      setTheme(document.documentElement.dataset.theme || 'dark');
      const size = document.createElement('button');
      size.className = 'settings-theme-choice';
      size.dataset.i18n = '';
      size.textContent = 'Texte agrandi';
      size.setAttribute('aria-pressed',String(document.documentElement.dataset.type === 'large'));
      size.onclick = async () => {
        const value = document.documentElement.dataset.type === 'large' ? 'normal' : 'large';
        document.documentElement.dataset.type = value;
        try { localStorage.setItem('wave.type',value); } catch {}
        size.setAttribute('aria-pressed',String(value === 'large'));
        scheduleLists();
        await DB.setSetting('typeSize',value);
      };
      settingsPanelContent.append(size);
    } else if (panel === 'languages') {
      WaveI18n.renderPicker(settingsPanelContent);
    } else if (panel === 'legal') {
      for (const [label, href] of [['Confidentialité', './confidentialite.html'], ['Informations légales et conditions d’utilisation', './conditions.html']]) {
        const link = document.createElement('a'); link.className = 'settings-legal-link';
        link.href = href; link.textContent = label; settingsPanelContent.appendChild(link);
      }
    }
    settingsMain.hidden = true; settingsPanel.hidden = false; WaveMotion.enter(settingsPanel);
  }));

  // ===== Profile Picture =====
  async function loadProfilePicture() {
    const pic = await DB.getSetting('profilePicture');
    if (pic) {
      const img = document.createElement('img');
      img.src = sanitizeURL(pic) || pic; // data: URLs internes acceptées
      img.alt = 'Profil';
      profileAvatar.innerHTML = '';
      profileAvatar.appendChild(img);
    }
  }

  profileAvatar.addEventListener('click', () => profileInput.click());

  const cropOverlay = $('#profileCropOverlay');
  const cropStage = $('#cropStage');
  const cropImage = $('#cropImage');
  const cropZoom = $('#cropZoom');
  let cropSource = null;
  let cropOffset = { x:0, y:0 };
  let cropRotation = 0;
  function cropScale() {
    if (!cropSource) return 1;
    const turned = cropRotation % 180 !== 0;
    return cropStage.clientWidth / Math.min(turned ? cropSource.naturalHeight : cropSource.naturalWidth, turned ? cropSource.naturalWidth : cropSource.naturalHeight) * Number(cropZoom.value);
  }
  function updateCrop() {
    if (!cropSource) return;
    const scale = cropScale();
    const side = cropStage.clientWidth;
    const turned = cropRotation % 180 !== 0;
    const width = (turned ? cropSource.naturalHeight : cropSource.naturalWidth) * scale;
    const height = (turned ? cropSource.naturalWidth : cropSource.naturalHeight) * scale;
    cropOffset.x = Math.max((side-width)/2, Math.min((width-side)/2, cropOffset.x));
    cropOffset.y = Math.max((side-height)/2, Math.min((height-side)/2, cropOffset.y));
    cropImage.style.width = `${cropSource.naturalWidth * scale}px`;
    cropImage.style.height = `${cropSource.naturalHeight * scale}px`;
    cropImage.style.transform = `translate(-50%, -50%) translate(${cropOffset.x}px, ${cropOffset.y}px) rotate(${cropRotation}deg)`;
  }
  function closeCrop() { WaveMotion.close(cropOverlay); cropSource = null; }
  $('#cropCancel').addEventListener('click', closeCrop);
  $('#cropRotate').addEventListener('click', () => { cropRotation = (cropRotation + 90) % 360; cropOffset = { x:0, y:0 }; updateCrop(); });
  cropZoom.addEventListener('input', updateCrop);
  let lastPointer = null;
  cropStage.addEventListener('pointerdown', e => {
    if (!cropSource) return;
    lastPointer = { id:e.pointerId, x:e.clientX, y:e.clientY };
    cropStage.setPointerCapture(e.pointerId);
  });
  cropStage.addEventListener('pointermove', e => {
    if (!lastPointer || lastPointer.id !== e.pointerId) return;
    cropOffset.x += e.clientX - lastPointer.x; cropOffset.y += e.clientY - lastPointer.y;
    lastPointer.x = e.clientX; lastPointer.y = e.clientY; updateCrop();
  });
  cropStage.addEventListener('pointerup', () => { lastPointer = null; });
  cropStage.addEventListener('pointercancel', () => { lastPointer = null; });
  $('#cropSave').addEventListener('click', async () => {
    if (!cropSource) return;
    const side = cropStage.clientWidth;
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 512;
    const ctx = canvas.getContext('2d');
    ctx.beginPath(); ctx.arc(256,256,256,0,Math.PI*2); ctx.clip();
    ctx.translate(256 + cropOffset.x * 512/side, 256 + cropOffset.y * 512/side);
    ctx.rotate(cropRotation * Math.PI/180);
    ctx.scale(cropScale() * 512/side, cropScale() * 512/side);
    ctx.drawImage(cropSource, -cropSource.naturalWidth/2, -cropSource.naturalHeight/2);
    const dataUrl = canvas.toDataURL('image/png');
    try {
      await DB.setSetting('profilePicture', dataUrl);
      const img = document.createElement('img'); img.src = dataUrl; img.alt = 'Profil';
      profileAvatar.replaceChildren(img);
      closeCrop(); showToast('Photo mise à jour');
    } catch { showToast('Impossible d’enregistrer la photo'); }
  });

  profileInput.addEventListener('change', async () => {
    const file = profileInput.files[0];
    if (!file) return;

    // Validation du type MIME réel (pas seulement l'extension)
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      showToast('Format non supporté. Utilise JPG, PNG, GIF ou WebP.');
      profileInput.value = '';
      return;
    }

    // Validation de la taille
    if (file.size > MAX_IMAGE_SIZE) {
      showToast('Image trop volumineuse (max 5 Mo).');
      profileInput.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target.result;
      // Vérifier que c'est bien une data:image/ URL
      if (!dataUrl.startsWith('data:image/')) {
        showToast('Format d\'image invalide.');
        return;
      }
      const img = new Image();
      img.onload = () => {
        cropSource = img; cropImage.src = dataUrl;
        cropRotation = 0; cropOffset = { x:0, y:0 }; cropZoom.value = '1';
        WaveMotion.open(cropOverlay); updateCrop();
      };
      img.onerror = () => showToast('Image illisible');
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
    profileInput.value = '';
  });

  function removeFromLibrary(id) {
    return DB.removeUserTrack(id).then(() => {
      Player.discard(id);
      favoriteIds.delete(id);
      tracksById.delete(id);
      userTracks = userTracks.filter(t => t.id !== id);
    });
  }

  // ===== Sort =====
  const SORT_OPTIONS = [
    { key:'custom',   label:'Tri personnalisé' },
    { key:'duration', label:'Durée' },
    { key:'title',    label:'Titre' },
    { key:'artist',   label:'Artiste' },
    { key:'rating',   label:'Note' },
  ];
  function applySort(tracks, sortState) {
    const st = sortState || librarySort;
    if (st.key === 'default') return [...tracks]; // ordre original de la playlist
    if (st.key === 'custom') {
      if (st === playlistSort) return [...tracks];
      const positions = new Map(libraryCustomOrder.map((id, i) => [id, i]));
      return [...tracks].sort((a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity));
    }
    const s = [...tracks];
    const asc = st.dir === 'asc';
    s.sort((a, b) => {
      if (st.key === 'rating') {
        const ra = window.WaveRatings?.getValue(a.id);
        const rb = window.WaveRatings?.getValue(b.id);
        if (ra == null) return rb == null ? 0 : 1;
        if (rb == null) return -1;
        return asc ? ra - rb : rb - ra;
      }
      let va, vb;
      switch (st.key) {
        case 'title':    va = transliterate(a.title);  vb = transliterate(b.title);  break;
        case 'artist':   va = transliterate(a.artist); vb = transliterate(b.artist); break;
        case 'duration': va = a.duration || 0;         vb = b.duration || 0;         break;
        default:         va = transliterate(a.title); vb = transliterate(b.title); break;
      }
      if (typeof va === 'string') return asc ? va.localeCompare(vb) : vb.localeCompare(va);
      return asc ? va - vb : vb - va;
    });
    return s;
  }
  window.addEventListener('wave:ratings-changed', () => {
    if (librarySort.key === 'rating' || playlistSort.key === 'rating') refreshLibraryView();
  });
  function renderSortRow(container, sortState, onSortChange, playlist = null, visibleTracks = []) {
    if (!visibleTracks.length) return;
    const st = sortState || librarySort;
    const onChange = onSortChange || (() => refreshLibraryView());
    const row = document.createElement('div');
    row.className = 'sort-row';
    const edit = document.createElement('button');
    edit.className = 'sort-pill'; edit.type = 'button';
    edit.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M9 6h12M9 12h12M9 18h12M3 6h2M3 12h2M3 18h2"/></svg><span>Modifier</span>';
    edit.addEventListener('click', () => openTrackOrganizer(playlist, visibleTracks));
    row.appendChild(edit);
    const sort = document.createElement('button');
    sort.className = 'sort-pill'; sort.type = 'button';
    sort.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M7 12h10M10 17h4"/><path d="m17 4 3 3-3 3"/></svg><span>Trier</span>';
    sort.setAttribute('aria-label', 'Trier les morceaux');
    sort.addEventListener('click', () => {
      const overlay = document.createElement('div');
      overlay.className = 'sort-sheet-backdrop';
      const sheet = document.createElement('div'); sheet.className = 'sort-sheet';
      sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-label', 'Trier les morceaux');
      sheet.innerHTML = '<h3>Trier par</h3>';
      SORT_OPTIONS.forEach(({ key, label }) => {
        const option = document.createElement('button'); option.type = 'button';
        option.className = 'sort-sheet-option' + (st.key === key || (key === 'custom' && st.key === 'default') ? ' active' : '');
        option.textContent = label + (st.key === key && key !== 'custom' ? (st.dir === 'asc' ? ' ↑' : ' ↓') : '');
        option.addEventListener('click', () => {
          if (st.key === key && key !== 'custom') st.dir = st.dir === 'asc' ? 'desc' : 'asc';
          else { st.key = key; st.dir = key === 'title' || key === 'artist' || key === 'custom' ? 'asc' : 'desc'; }
          WaveMotion.close(overlay, true); onChange();
        });
        sheet.appendChild(option);
      });
      overlay.appendChild(sheet);
      overlay.addEventListener('click', e => { if (e.target === overlay) WaveMotion.close(overlay, true); });
      overlay.addEventListener('keydown', e => { if (e.key === 'Escape') WaveMotion.close(overlay, true); });
      document.body.appendChild(overlay);
      sheet.querySelector('button')?.focus();
    });
    const selected = SORT_OPTIONS.find(item=>item.key===st.key) || SORT_OPTIONS[0];
    const label=sort.querySelector('span');
    label.textContent=selected.label + (selected.key==='custom' ? '' : st.dir==='asc'?' ↑':' ↓');
    sort.setAttribute('aria-label',WaveI18n.t('Trier')+' : '+WaveI18n.t(selected.label));
    sort.title=sort.getAttribute('aria-label');
    row.prepend(sort);
    if (!playlist) {
      const shuffle=document.createElement('button');
      shuffle.className='order-shuffle icon-btn';
      shuffle.setAttribute('aria-label',WaveI18n.t('Lecture aléatoire'));
      shuffle.append(btnShuffle.querySelector('svg').cloneNode(true));
      shuffle.onclick=()=>shufflePlay(visibleTracks);
      const play=document.createElement('button');
      play.className='round-play'; play.innerHTML=playSymbol;
      play.setAttribute('aria-label',WaveI18n.t('Lire'));
      play.onclick=()=>playOrder(visibleTracks);
      row.append(shuffle,play);
    }
    container.insertBefore(row, container.firstChild);
  }

  // L'éditeur travaille sur une copie et enregistre seulement à « Sauvegarder ».
  function openTrackOrganizer(playlist, tracks, firstId, isFavorites) {
    if ($('.organizer-overlay')) return;
    const favoritesView = isFavorites ?? (!playlist && $('#viewLibrary').classList.contains('active') && $('.library-tabs .tab-btn.active')?.dataset.tab === 'favorites');
    const allIds = tracks.map(t => t.id);
    const action = playlist ? 'Retirer de la playlist' : favoritesView ? 'Retirer des favoris' : 'Supprimer de la bibliothèque';
    const ids = [...allIds];
    const selected = new Set(firstId ? [firstId] : []);
    const overlay = document.createElement('div'); overlay.className = 'organizer-overlay';
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', playlist ? 'Modifier la playlist' : 'Modifier la bibliothèque');
    overlay.innerHTML = `<div class="organizer-panel"><div class="organizer-head">
      <button type="button" class="organizer-cancel">Annuler</button><h3>${playlist ? 'Modifier la playlist' : 'Modifier les morceaux'}</h3>
      <button type="button" class="organizer-save">Sauvegarder</button></div>
      <p class="organizer-hint" aria-live="polite"></p>
      <div class="organizer-list"></div>
      <div class="organizer-batch">
        <button class="organizer-fav" type="button">+ Favoris</button>
        <button class="organizer-playlist" type="button">+ Playlist</button>
      </div>
      <div class="organizer-foot">
      <button type="button" class="organizer-all">Tout sélectionner</button>
      <button type="button" class="organizer-remove" disabled>${playlist || favoritesView ? 'Retirer' : 'Supprimer'} (0)</button></div></div>`;
    const list = overlay.querySelector('.organizer-list');
    const remove = overlay.querySelector('.organizer-remove');
    const dragController = WaveOrganizerDrag.attach(list, overlay, order => {
      ids.splice(0, ids.length, ...order);
    });
    const closeOrganizer = () => { dragController.destroy(); WaveMotion.close(overlay, true); };
    const updateSelected = () => {
      const hint=overlay.querySelector('.organizer-hint');
      hint.textContent=selected.size ? WaveI18n.t(action)+' · '+WaveI18n.trackCount(selected.size) :
        (WaveI18n.locale==='fr'?'Sélectionne les morceaux ou glisse les poignées pour les déplacer.':WaveI18n.t('Tri personnalisé'));
      remove.disabled = !selected.size;
      remove.textContent = WaveI18n.t(playlist || favoritesView ? 'Retirer':'Supprimer')+' (' + selected.size + ')';
      overlay.querySelector('.organizer-batch').hidden = !selected.size;
      overlay.querySelector('.organizer-all').textContent = selected.size === ids.length && ids.length ? 'Tout désélectionner' : 'Tout sélectionner';
    };
    const render = () => {
      dragController.cancel();
      list.innerHTML = '';
      ids.forEach((id, index) => {
        const track = findTrack(id); if (!track) return;
        const row = document.createElement('div'); row.className = 'organizer-track';
        row.dataset.trackId = id;
        const cover = sanitizeURL(generateArtwork(track)) || generateArtwork(track);
        row.innerHTML = `<button type="button" class="organizer-check" aria-label="Sélectionner ${esc(track.title)}" aria-pressed="${selected.has(id)}">${selected.has(id) ? '✓' : '○'}</button>
          <img src="${esc(cover)}" alt=""><div class="organizer-meta"><strong>${esc(track.title)}</strong><small>${esc(track.artist)}</small></div>
          <button type="button" class="organizer-handle" aria-label="Déplacer ${esc(track.title)}. Flèches haut et bas au clavier"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>`;
        row.addEventListener('click', e => {
          if (e.target.closest('.organizer-handle')) return;
          if (selected.has(id)) selected.delete(id); else selected.add(id);
          const check = row.querySelector('.organizer-check');
          check.setAttribute('aria-pressed', String(selected.has(id)));
          check.textContent = selected.has(id) ? '✓' : '○';
          updateSelected();
        });
        const handle = row.querySelector('.organizer-handle');
        handle.addEventListener('click', e => e.stopPropagation());
        handle.addEventListener('keydown', e => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault(); const index = ids.indexOf(id), next = index + (e.key === 'ArrowUp' ? -1 : 1);
          if (next < 0 || next >= ids.length) return;
          ids.splice(index, 1); ids.splice(next, 0, id); render();
          list.children[next]?.querySelector('.organizer-handle')?.focus();
        });
        list.appendChild(row);
      });
      updateSelected();
    };
    overlay.querySelector('.organizer-playlist').addEventListener('click', () => {
      if (selected.size) openPlaylistModal([...selected]);
    });
    overlay.querySelector('.organizer-fav').addEventListener('click', async () => {
      for (const id of [...selected]) if (!favoriteIds.has(id)) await toggleFavorite(id);
      showToast('Ajouté aux favoris');
      refreshAllViews();
    });
    overlay.querySelector('.organizer-cancel').addEventListener('click', () => closeOrganizer());
    overlay.querySelector('.organizer-all').addEventListener('click', () => {
      if (selected.size === ids.length) selected.clear(); else ids.forEach(id => selected.add(id)); render();
    });
    overlay.querySelector('.organizer-remove').addEventListener('click', async () => {
      if (!selected.size) return;
      if (!playlist && !favoritesView && !await showConfirm(`Supprimer définitivement ${selected.size} morceau${selected.size > 1 ? 'x' : ''} de la bibliothèque ?`)) return;
      // La suppression de la bibliothèque est appliquée à la sauvegarde.
      const keep=ids.filter(id=>!selected.has(id));
      ids.splice(0,ids.length,...keep);
      selected.clear(); render();
    });
    overlay.querySelector('.organizer-save').addEventListener('click', async () => {
      dragController.cancel();
      if (playlist) {
        const latest = await DB.getPlaylist(playlist.id);
        if (!latest) { closeOrganizer(); return; }
        const scope=new Set(allIds), present=new Set(latest.trackIds);
        latest.trackIds = [...ids.filter(id=>present.has(id)), ...latest.trackIds.filter(id=>!scope.has(id))];
        await DB.updatePlaylist(latest); playlistSort.key = 'custom';
      } else {
        const kept = new Set(ids);
        const removed = allIds.filter(id => !kept.has(id));
        for (const id of removed) {
          if (favoritesView) { if (favoriteIds.has(id)) await toggleFavorite(id); }
          else await removeFromLibrary(id);
        }
        if (removed.length && !favoritesView) await loadUserTracks();
        // A filtered edit only changes the slots of the edited tracks.
        const scope = new Set(allIds);
        const base=applySort(getAllTracks(),{key:'custom'}).map(t=>t.id);
        let cursor=0;
        libraryCustomOrder = base.map(id=>scope.has(id) && kept.has(id) ? ids[cursor++] : id);
        await DB.setSetting('libraryCustomOrder', libraryCustomOrder);
        librarySort.key = 'custom';
      }
      closeOrganizer(); refreshAllViews();
      showToast('Ordre enregistré');
    });
    overlay.addEventListener('click', e => { if (e.target === overlay) closeOrganizer(); });
    overlay.addEventListener('keydown', e => { if (e.key === 'Escape') closeOrganizer(); });
    document.body.appendChild(overlay); render();
    overlay.querySelector('.organizer-cancel').focus();
    if (firstId) list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'center'});
  }

  // ===== Translitération pour recherche multilingue =====
  function transliterate(str) {
    return (str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }
  const searchKeys = new WeakMap();
  function searchFilter(tracks, query) {
    const q = transliterate(query.trim());
    if (!q) return tracks;
    return tracks.filter(track => {
      const fields = [track.title, track.artist, track.album].join('\n');
      let key = searchKeys.get(track);
      if (key?.fields !== fields) {
        key = {fields, normalized:transliterate(fields)};
        searchKeys.set(track, key);
      }
      return key.normalized.includes(q);
    });
  }

  // ===== Extraction complète des métadonnées (ID3 + fallback nom de fichier) =====
  let metadataScriptPromise;
  function loadMetadataReader() {
    if (window.jsmediatags) return Promise.resolve();
    if (!metadataScriptPromise) metadataScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/jsmediatags/3.9.5/jsmediatags.min.js';
      script.integrity = 'sha384-JpTt7qxVx1X/pHeYiCfqFdKRu2HF1MBGr1kEXtbNIGwwryGWMbbW78onU3bdkAHZ';
      script.crossOrigin = 'anonymous';
      script.referrerPolicy = 'no-referrer';
      const deadline = setTimeout(() => { script.remove(); reject(new Error('Metadata timeout')); }, 8000);
      script.onload = () => { clearTimeout(deadline); resolve(); };
      script.onerror = () => { clearTimeout(deadline); reject(new Error('Metadata unavailable')); };
      document.head.appendChild(script);
    }).catch(() => { metadataScriptPromise = null; });
    return metadataScriptPromise;
  }

  async function extractAllMetadata(file) {
    await loadMetadataReader();
    const { title: nameTitle, artist: nameArtist } = parseName(file.name);
    return new Promise((resolve) => {
      const fallback = { title: nameTitle, artist: nameArtist, album: '', genre: '', releaseYear: null, coverArt: null };
      if (!window.jsmediatags) { resolve(fallback); return; }
      try {
        const timer=setTimeout(()=>resolve(fallback),6000);
        jsmediatags.read(file, {
          onSuccess: (tag) => {
            const t = tag.tags || {};
            const title  = (t.title  || '').trim() || nameTitle;
            const artist = (t.artist || '').trim() || nameArtist;
            const album  = (t.album  || '').trim();
            // Nettoyer le genre ID3v1 (ex: "(17)" → "Rock")
            const rawGenre = (t.genre || '').trim();
            const genre = rawGenre.replace(/^\(?\d+\)?\s*/, '').trim();
            // Année — ID3v2.3 (TYER) ou ID3v2.4 (TDRC)
            const yearRaw = (t.year || (t.TDRC && t.TDRC.data) || '').toString().trim();
            const releaseYear = yearRaw ? (parseInt(yearRaw.slice(0, 4)) || null) : null;
            // Jaquette
            let coverArt = null;
            const pic = t.picture;
            if (pic) {
              try {
                const bytes = new Uint8Array(pic.data);
                let b = '';
                bytes.forEach(c => b += String.fromCharCode(c));
                const dataUrl = `data:${pic.format};base64,${btoa(b)}`;
                if (dataUrl.startsWith('data:image/')) coverArt = dataUrl;
              } catch {}
            }
            clearTimeout(timer);
            resolve({ title, artist, album, genre, releaseYear, coverArt, tagged:!!(t.title && t.artist) });
          },
          onError: () => { clearTimeout(timer); resolve(fallback); },
        });
      } catch { resolve(fallback); }
    });
  }

  // ===== Options Sheet =====
  const optionsOverlay = $('#optionsOverlay');
  const optionsList    = $('#optionsList');
  const optionsArtwork = $('#optionsArtwork');
  const optionsTitle   = $('#optionsTitle');
  const optionsArtist  = $('#optionsArtist');

  function showTrackOptions(track, ctx = {}) {
    optionsOverlay.dataset.context = 'track';
    optionsOverlay.dataset.trackId = track.id;
    // Artwork
    const artSrc = sanitizeURL(generateArtwork(track)) || generateArtwork(track);
    optionsArtwork.innerHTML = '';
    const img = document.createElement('img');
    img.src = artSrc; img.alt = '';
    optionsArtwork.appendChild(img);
    optionsTitle.textContent  = track.title;
    optionsArtist.textContent = track.artist;

    optionsList.innerHTML = '';
    const addItem = (icon, label, cls, handler) => {
      const btn = document.createElement('button');
      btn.className = 'options-item' + (cls ? ' ' + cls : '');
      btn.innerHTML = icon;
      const span = document.createElement('span');
      span.dataset.i18n = '';
      span.textContent = label;
      btn.appendChild(span);
      btn.addEventListener('click', () => { closeOptionsSheet(); handler(); });
      optionsList.insertBefore(btn,cls === 'danger' ? null : optionsList.querySelector('.danger'));
      return btn;
    };

    addItem('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
      'Ajouter à une playlist', '', () => openPlaylistModal(track.id));

    addItem('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
      'Modifier les informations', '', () => openTrackEdit(track));

    addItem('<span class="rating-option-icon" aria-hidden="true">★</span>', 'Noter ce morceau', '', () => window.WaveRatings.open(track.id));

    // Retirer de la playlist / Supprimer
    if (ctx.favorites) {
      addItem(playerFavorite.querySelector('svg').outerHTML, 'Retirer des favoris','',async()=>{
        if (favoriteIds.has(track.id)) await toggleFavorite(track.id);
        refreshAllViews();
      });
    } else if (ctx.playlistId) {
      addItem('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
        'Retirer de la playlist', '', async () => {
          await DB.removeTrackFromPlaylist(ctx.playlistId, track.id);
          showToast('Retiré de la playlist');
          ctx.onRemove?.();
        });
    } else {
      addItem('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
        'Supprimer', 'danger', async () => {
          const ok = await showConfirm(`Supprimer « ${track.title} » de la bibliothèque et de toutes les playlists ?`);
          if (!ok) return;
          await removeFromLibrary(track.id);
          showToast(`"${track.title}" supprimé`);
          refreshAllViews();
        });
    }

    // Télécharger
    addItem('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
      'Télécharger le fichier', '', async () => {
        try {
          const blob = await DB.getUserAudioBlob(track.id);
          if (!blob) { showToast('Fichier introuvable'); return; }
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = track.fileName || (track.title + '.mp3');
          document.body.appendChild(a); a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          showToast('Téléchargement lancé');
        } catch { showToast('Erreur lors du téléchargement'); }
      });

    // Copier le lien YouTube (uniquement pour les morceaux YouTube)
    if (track.youtubeId) {
      addItem('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
        'Copier le lien YouTube', '', async () => {
          const ytUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(track.youtubeId)}`;
          try { await navigator.clipboard.writeText(ytUrl); showToast('Lien copié'); }
          catch { showToast('Impossible de copier'); }
        });
    }

    // Partager
    if (navigator.share) {
      addItem('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>',
        'Partager', '', async () => {
          try {
            const shareData = { title: track.title, text: `${track.artist} — ${track.title}` };
            if (track.youtubeId) shareData.url = `https://www.youtube.com/watch?v=${encodeURIComponent(track.youtubeId)}`;
            await navigator.share(shareData);
          } catch (err) { if (err.name !== 'AbortError') showToast('Partage non disponible'); }
        });
    }

    if (track.userImported) {
      if(WaveIdentify.canIdentify(track)) {
      const identifyButton=addItem('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>', 'Rechercher et corriger les informations', '', () => requestCorrection(track));
      identifyButton.dataset.identifyAction='true';
      }
      if(track.originalMetadata) addItem('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 4v6h6M3 10a9 9 0 1 1 2 8"/></svg>', 'Rétablir les informations d’origine', '', async () => {
        const updated=await DB.updateUserTrack(track.id,{...track.originalMetadata,metadataLocked:true,identification:{status:'restored'}});
        if(updated) await refreshIdentifiedTrack(updated);
      });
    }
    WaveMotion.open(optionsOverlay);
  }

  function showPlaylistOptions(pl) {
    optionsOverlay.dataset.context = 'playlist';
    optionsArtwork.innerHTML = '';
    {
      const img = document.createElement('img'); img.src = playlistImage(pl); img.alt = '';
      optionsArtwork.appendChild(img);
    }
    optionsTitle.textContent = pl.name;
    optionsArtist.textContent = 'Playlist';
    optionsList.innerHTML = '';
    const option = (label, icon, action, danger = false) => {
      const button = document.createElement('button');
      button.className = 'options-item' + (danger ? ' danger' : '');
      button.innerHTML = icon;
      const span = document.createElement('span'); span.dataset.i18n = ''; span.textContent = label; button.appendChild(span);
      button.addEventListener('click', () => { closeOptionsSheet(); action(); });
      optionsList.appendChild(button);
    };
    option('Renommer la playlist', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>', async () => {
      const name = await askPlaylistName(pl.name);
      if (!name || name === pl.name) return;
      pl.name = name; await DB.updatePlaylist(pl);
      showToast('Playlist renommée'); renderPlaylistDetail(pl.id);
    });
    option('Supprimer la playlist', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>', async () => {
      if (!await showConfirm(`Supprimer la playlist « ${pl.name} » ?`)) return;
      await DB.deletePlaylist(pl.id);
      currentPlaylistView = null; showToast('Playlist supprimée'); refreshLibraryView();
    }, true);
    WaveMotion.open(optionsOverlay);
  }

  function closeOptionsSheet() { WaveMotion.close(optionsOverlay); }
  optionsOverlay.addEventListener('click', (e) => { if (e.target === optionsOverlay) closeOptionsSheet(); });

  const trackEditModal = $('#trackEditModal');
  const trackEditForm = $('#trackEditForm');
  const trackEditCover = $('#trackEditCover');
  const trackEditPreview = $('#trackEditPreview');
  let editingTrack = null;
  let editedCover = null;
  let coverReadPromise = null;
  let coverToken = 0;
  function closeTrackEdit() {
    coverToken++;
    WaveMotion.close(trackEditModal); editingTrack = null;
    trackEditForm.reset();
  }
  function openTrackEdit(track) {
    coverToken++;
    editingTrack = track;
    editedCover = track.coverArt || null;
    coverReadPromise = null;
    $('#trackEditTitle').value = track.title;
    $('#trackEditArtist').value = track.artist;
    trackEditCover.value = '';
    trackEditPreview.src = sanitizeURL(generateArtwork(track));
    WaveMotion.open(trackEditModal);
    $('#trackEditTitle').focus();
  }
  $('#trackEditClose').addEventListener('click', closeTrackEdit);
  trackEditModal.addEventListener('click', e => { if (e.target === trackEditModal) closeTrackEdit(); });
  $('#trackEditRemoveCover').addEventListener('click', () => {
    if (!editingTrack) return;
    coverToken++; coverReadPromise = null;
    editedCover = null; trackEditCover.value = '';
    trackEditPreview.src = sanitizeURL(generateArtwork({ ...editingTrack, coverArt:null }));
  });
  trackEditCover.addEventListener('change', async () => {
    const file = trackEditCover.files[0]; if (!file) return;
    const token = ++coverToken;
    if (!ALLOWED_IMAGE_TYPES.includes(file.type) || file.size > MAX_IMAGE_SIZE) {
      showToast('Utilise une image JPG, PNG, GIF ou WebP de moins de 5 Mo.');
      trackEditCover.value = ''; return;
    }
    try {
      coverReadPromise = new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(reader.result);
        reader.onerror = reject; reader.readAsDataURL(file);
      });
      const dataUrl = await coverReadPromise;
      if (!editingTrack || token !== coverToken) return;
      if (!dataUrl.startsWith('data:image/')) throw new Error('Image invalide');
      editedCover = dataUrl; trackEditPreview.src = dataUrl;
    } catch { if (token === coverToken) { coverReadPromise = null; showToast('Image illisible'); } }
  });
  trackEditForm.addEventListener('submit', async e => {
    e.preventDefault(); if (!editingTrack) return;
    if (coverReadPromise) {
      try { await coverReadPromise; } catch { showToast('Image illisible'); return; }
    }
    const title = $('#trackEditTitle').value.trim();
    const artist = $('#trackEditArtist').value.trim();
    if (!title || !artist) { showToast('Indique un titre et un artiste.'); return; }
    const changes = { title, artist, coverArt:editedCover, metadataLocked:true,identification:{status:'edited'},
      originalMetadata:editingTrack.originalMetadata||{title:editingTrack.title,artist:editingTrack.artist} };
    try {
      await DB.updateUserTrack(editingTrack.id, changes);
      Object.assign(editingTrack, changes);
      const current = Player.getCurrentTrack();
      if (current?.id === editingTrack.id) {
        Object.assign(current, changes);
        playerTitle.textContent = nowPlayingTitle.textContent = title;
        playerArtist.textContent = nowPlayingArtist.textContent = artist;
        for (const host of [playerArtwork, nowPlayingArtwork]) {
          const img = document.createElement('img'); img.src = sanitizeURL(generateArtwork(current)); img.alt = '';
          host.replaceChildren(img);
        }
        WaveListening.colors(nowPlayingArtwork.firstChild,current.color);
        Player.updateMediaMetadata(current);
      }
      closeTrackEdit(); refreshAllViews(); showToast('Morceau mis à jour');
    } catch { showToast('Impossible de modifier le morceau'); }
  });

  // ===== Track Element =====
  /**
   * Crée un élément de piste audio.
   * SÉCURITÉ : toutes les données utilisateur sont échappées via esc() ou textContent.
   */
  function createTrackElement(track, index, list, opts = {}) {
    const { playlistId, onRemoveFromPlaylist } = opts;
    const wrap = document.createElement('div');
    wrap.className = 'track-item-wrap';
    const div = document.createElement('div');
    div.className = 'track-item';
    div.dataset.trackId = track.id;
    div.tabIndex = 0;
    div.addEventListener('keydown', event => {
      if (event.target === div && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault(); event.stopPropagation(); div.click();
      }
    });
    const ct = Player.getCurrentTrack();
    if (ct && ct.id === track.id) div.classList.add('playing');


    const artSrc = sanitizeURL(generateArtwork(track)) || generateArtwork(track);

    const optionsBtn = `<button class="icon-btn track-options-btn" title="Options">
      <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/></svg>
    </button>`;

    // ⚠️ SÉCURITÉ : esc() appliqué sur toutes les données dynamiques
    div.innerHTML = `

      <div class="track-artwork">
        <img loading="lazy" decoding="async" src="${esc(artSrc)}" alt="">
        ${ct && ct.id === track.id && Player.getIsPlaying() ? `<div class="playing-indicator"><div class="bars"><div class="bar"></div><div class="bar"></div><div class="bar"></div></div></div>` : ''}
      </div>
      <div class="track-info">
        <div class="track-title">${esc(track.title)}</div>
        <div class="track-artist">${esc(track.artist)}${track.album ? ' — ' + esc(track.album) : ''}</div>
      </div>
      <div class="track-actions">
        <span class="track-duration">${formatDuration(track.duration)}</span>
        <button class="icon-btn fav-btn" title="Favori">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
        </button>
        ${optionsBtn}
      </div>`;

    {
      const isFav = favoriteIds.has(track.id);
      const fb = div.querySelector('.fav-btn');
      if (isFav) { fb.classList.add('fav-active'); fb.querySelector('svg').setAttribute('fill', 'currentColor'); }
      fb.setAttribute('aria-label', isFav ? 'Retirer des favoris' : 'Ajouter aux favoris');
    }

    div.querySelector('.fav-btn').addEventListener('click', async (e) => {
      e.stopPropagation();
      await favoriteAction(track.id);
    });

    div.querySelector('.track-options-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      showTrackOptions(track, {
        playlistId, favorites:opts.favorites,
        onRemove: () => {
          wrap.style.cssText = 'transition:opacity .2s,transform .2s;opacity:0;transform:translateX(10px)';
          setTimeout(() => { wrap.remove(); onRemoveFromPlaylist?.(); }, 200);
        },
      });
    });

    let lpTimer = null;
    const cancelHold = () => clearTimeout(lpTimer);
    div.addEventListener('touchstart', event => {
      cancelHold();
      if (event.touches.length !== 1 || event.target.closest('button')) return;
      lpTimer = setTimeout(async () => {
        const playlist = playlistId ? await DB.getPlaylist(playlistId) : null;
        if (!div.isConnected || !div.closest('.view.active') || (playlistId && !playlist)) return;
        openTrackOrganizer(playlist, list, track.id, opts.favorites);
      }, 500);
    }, { passive: true });
    for (const evt of ['touchend', 'touchmove', 'touchcancel']) div.addEventListener(evt, cancelHold, { passive:true });
    div.addEventListener('click', (e) => {
      if (e.target.closest('button') || $('.organizer-overlay')) return;
      if (ytMode) exitYTMode();
      Player.setQueue(list, index);
      Player.play(track);
    });

    wrap.appendChild(div);
    return wrap;
  }

  // ===== Playlist Modal =====
  let modalTrackIds = null;
  async function openPlaylistModal(idOrIds) {
    modalTrackIds = Array.isArray(idOrIds) ? idOrIds : [idOrIds];
    const pls = await DB.getPlaylists();
    playlistModalBody.innerHTML = '';
    if (!pls.length) {
      playlistModalBody.innerHTML = '<p class="empty-state" style="padding:20px 0;">Aucune playlist.</p>';
    } else {
      pls.forEach(pl => {
        const opt = document.createElement('button');
        opt.className = 'playlist-option';
        // ⚠️ SÉCURITÉ : pl.name échappé via esc()
        const coverSrc = pl.coverImage ? sanitizeURL(pl.coverImage) || '' : '';
        const imgHtml = pl.coverImage
          ? `<div class="pl-color" style="background:${esc(pl.coverColor)};overflow:hidden"><img src="${esc(coverSrc)}" style="width:100%;height:100%;object-fit:cover;border-radius:3px" alt=""></div>`
          : `<div class="pl-color" style="background:${esc(pl.coverColor)}"></div>`;
        const nameSpan = document.createElement('span');
        nameSpan.textContent = pl.name; // textContent = sûr
        opt.innerHTML = imgHtml;
        opt.appendChild(nameSpan);
        opt.addEventListener('click', async () => {
          for (const tid of modalTrackIds) await DB.addTrackToPlaylist(pl.id, tid);
          showToast(`${modalTrackIds.length > 1 ? modalTrackIds.length + ' morceaux ajoutés' : 'Ajouté'} à "${pl.name}"`);
          WaveMotion.close(playlistModal);
        });
        playlistModalBody.appendChild(opt);
      });
    }
    WaveMotion.open(playlistModal);
  }
  closePlaylistModal.addEventListener('click', () => { WaveMotion.close(playlistModal); });
  playlistModal.addEventListener('click', (e) => { if (e.target === playlistModal) WaveMotion.close(playlistModal); });
  createPlaylistBtn.addEventListener('click', async () => {
    const name = await askPlaylistName();
    if (!name) return;
    const pl = await DB.createPlaylist(name);
    if (modalTrackIds?.length) {
      for (const tid of modalTrackIds) await DB.addTrackToPlaylist(pl.id, tid);
      showToast(`"${pl.name}" créée avec ${modalTrackIds.length} morceau${modalTrackIds.length !== 1 ? 'x' : ''}`);
    } else { showToast(`"${pl.name}" créée`); }
    WaveMotion.close(playlistModal);
    const at = $('.library-tabs .tab-btn.active');
    if (at?.dataset.tab === 'playlists' && $('#viewLibrary').classList.contains('active')) refreshLibraryView();
  });

  // ===== Track List =====
  // A bounded DOM for big libraries. Keep the whole queue, including rows
  // outside the window. Rows in the overlapping part retain their focus.
  const listPainters = new Map();
  const scroller = $('.main-content');
  let listFrame;
  function paintLists() {
    listFrame = 0;
    for (const [root,paint] of listPainters) {
      if (!root.isConnected) listPainters.delete(root);
      else if (root.closest('.view.active')) paint();
    }
  }
  function scheduleLists() {
    if (!listFrame) listFrame = requestAnimationFrame(paintLists);
  }
  scroller.addEventListener('scroll', scheduleLists, {passive:true});
  window.addEventListener('resize', scheduleLists);
  function renderTrackList(container, tracks, opts = {}) {
    container.replaceChildren();
    container.style.paddingBlock='';
    listPainters.delete(container);
    if (!tracks.length) { container.innerHTML = '<p class="empty-state">Aucun morceau trouvé.</p>'; return; }
    const bounded = tracks.length > 100;
    container.classList.toggle('windowed', bounded);
    let start = -1, end = -1;
    const paint = () => {
      let lo = 0, hi = tracks.length;
      if (bounded) {
        const height = parseFloat(getComputedStyle(container).getPropertyValue('--row-size')) || 68;
        const top = scroller.getBoundingClientRect().top - container.getBoundingClientRect().top;
        lo = Math.min(tracks.length-1, Math.max(0, Math.floor(top/height) - 12));
        hi = Math.max(lo+1, Math.min(tracks.length, Math.ceil((top+scroller.clientHeight)/height) + 12));
        container.style.paddingBlock = (lo*height) + 'px ' + ((tracks.length-hi)*height) + 'px';
      }
      if (lo === start && hi === end) return;
      const focused = container.contains(document.activeElement);
      const old = new Map([...container.children].map(row => [Number(row.dataset.index), row]));
      for (const [i,row] of old) if (i<lo || i>=hi) row.remove();
      for (let i=lo; i<hi; i++) {
        if (old.has(i)) continue;
        const row = createTrackElement(tracks[i], i, tracks, opts);
        row.dataset.index = i;
        row.setAttribute('role','listitem');
        row.setAttribute('aria-posinset', i+1);
        row.setAttribute('aria-setsize',tracks.length);
        container.insertBefore(row,container.children[i-lo] || null);
      }
      if (focused && !container.contains(document.activeElement)) container.querySelector('.track-item')?.focus({preventScroll:true});
      start=lo; end=hi;
      window.WaveRatings?.decorate(container);
    };
    container.setAttribute('role','list');
    if (bounded) listPainters.set(container, paint);
    paint(); scheduleLists();
  }

  // ===== Home View =====
  const playSymbol = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4a1 1 0 0 1 1.5-.86l13 8a1 1 0 0 1 0 1.72l-13 8A1 1 0 0 1 6 20z"/></svg>';
  function playOrder(tracks,index=0,startAt=0) {
    if (!tracks.length) return;
    if (ytMode) exitYTMode();
    if (shuffleActive) {
      shuffleActive=Player.toggleShuffle();
      for (const button of [btnShuffle,npBtnShuffle]) button.classList.remove('active');
    }
    Player.setQueue(tracks,index);
    Player.play(tracks[index],startAt);
  }
  function playlistImage(pl) {
    return sanitizeURL(pl.coverImage || '') || generateArtwork({id:pl.id,title:pl.name,color:pl.coverColor});
  }
  function playlistCard(pl) {
    const card=document.createElement('button');
    card.className='playlist-card has-cover';
    card.dataset.playlistId=pl.id;
    const time=pl.trackIds.reduce((sum,id)=>sum+(findTrack(id)?.duration || 0),0);
    card.innerHTML=`<img class="playlist-card-cover-img" loading="lazy" alt="" src="${esc(playlistImage(pl))}">
      <span class="playlist-card-info">
        <span class="playlist-card-name" translate="no">${esc(pl.name)}</span>
        <span class="playlist-card-count">${WaveI18n.trackCount(pl.trackIds.length)}${time?' · '+formatTotalDuration(time):''}</span>
      </span>`;
    card.onclick=()=>openCollection('playlists',pl.id);
    return card;
  }
  function openCollection(tab='all',id=null) {
    const fromLibrary=$('#viewLibrary').classList.contains('active');
    return WaveMotion.navigate(scroller,async frame=>{
      if (!fromLibrary) {
        const old=$('.nav-btn.active').dataset.view;
        viewScrollPositions.set(old,scroller.scrollTop);
        navBtns.forEach(btn=>btn.classList.toggle('active',btn.dataset.view==='library'));
        views.forEach(view=>view.classList.toggle('active',view.id==='viewLibrary'));
        librarySearchQuery=libSearchInput.value='';
        libSearchClear.hidden=true;
      }
      $$('.library-tabs .tab-btn').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));
      if (id) {
        playlistGridFrame=fromLibrary ? frame : null;
        playlistGridScroll=fromLibrary ? scroller.scrollTop : 0;
        playlistSort={ key:'custom', dir:'asc' };
      }
      currentPlaylistView=id;
      await refreshLibraryView();
      scroller.scrollTop=0;
      scroller.dispatchEvent(new Event('scroll'));
    },1);
  }
  function askPlaylistName(initial='') {
    const dialog=$('#nameSheet'), input=$('#nameInput'), save=$('#submitName');
    $('#nameHeading').textContent=initial?'Renommer la playlist':'Nouvelle playlist';
    save.textContent=initial?'Enregistrer':'Créer';
    input.value=initial;
    dialog.returnValue='';
    $('#cancelName').onclick=()=>dialog.close();
    input.oninput=()=>{save.disabled=!validatePlaylistName(input.value);};
    input.oninput();
    dialog.querySelector('form').onsubmit=e=>{
      e.preventDefault();
      if (!save.disabled) dialog.close('save');
    };
    dialog.showModal();
    input.focus(); input.select();
    return new Promise(resolve=>dialog.onclose=()=>resolve(dialog.returnValue==='save'?validatePlaylistName(input.value):null));
  }

  let homeRevision=0;
  async function refreshHomeView() {
    const rev=++homeRevision, home=$('#homeContent');
    const [recent,playlists]=await Promise.all([DB.getRecent(),DB.getPlaylists()]);
    if (rev!==homeRevision) return;
    if (!userTracks.length) {
      home.innerHTML=`<div class="home-empty">
        <img src="${generateArtwork({id:'wave',color:'#9b4816'})}" alt="">
        <h3 data-i18n>Ta musique, même hors ligne</h3>
        <p data-i18n>Ajoute tes premiers morceaux depuis Fichiers.</p>
        <button class="import-btn" id="homeImport" data-i18n>Choisir les fichiers</button>
      </div>`;
      $('#homeImport').onclick=()=>{
        $('.nav-btn[data-view=import]').click();
        $('#chooseFilesTab')?.click();
        fileInput.click();
      };
      return;
    }
    const played=recent.map(r=>findTrack(r.id)).filter(Boolean).slice(0,8);
    const newest=getAllTracks().sort((a,b)=>(b.importedAt||0)-(a.importedAt||0));
    const live=Player.getCurrentTrack();
    const saved=WaveListening.resume();
    const track=live || findTrack(saved?.id) || played[0] || newest[0];
    const start=live ? Player.position().currentTime : saved?.id===track.id ? saved.seconds : 0;
    const label=live && Player.getIsPlaying()?'En lecture':start>0?'Reprendre':'Écouter';
    home.innerHTML=`<button id="resumeCard">
      <img alt="" src="${esc(sanitizeURL(generateArtwork(track)))}">
      <span class="resume-copy">
        <small><span data-i18n>${label}</span>${start?' · '+formatDuration(start):''}</small>
        <strong translate="no">${esc(track.title)}</strong><span translate="no">${esc(track.artist)}</span>
      </span>
      <span class="round-play">${playSymbol}</span>
    </button>
    <div class="section" id="shortcuts" hidden>
      <h3 class="section-title">Playlists</h3><div id="quickPlaylists"></div>
    </div>
    <div class="section" id="recentSection" hidden>
      <h3 class="section-title">Récemment joués</h3><div class="track-list" id="recentTracks"></div>
    </div>
    <div class="section">
      <div class="added-header"><h3 class="section-title">Ajouts récents</h3>
        <button id="seeLibrary" data-i18n>Voir tout</button>
      </div>
      <div class="track-list" id="newTracks"></div>
    </div>`;
    $('#resumeCard').dataset.trackId=track.id;
    $('#resumeCard').onclick=()=>{
      if (!ytMode && Player.getCurrentTrack()?.id===track.id) {
        if (Player.getIsPlaying()) $('#expandPlayer').click();
        else Player.togglePlay();
      } else playOrder(newest,newest.findIndex(item=>item.id===track.id),start);
    };
    $('#seeLibrary').onclick=()=>openCollection();
    if (playlists.length) {
      $('#shortcuts').hidden=false;
      $('#quickPlaylists').append(...playlists.slice(0,6).map(playlistCard));
    }
    if (played.length) {
      $('#recentSection').hidden=false;
      renderTrackList($('#recentTracks'),played,{favorites:false});
    }
    renderTrackList($('#newTracks'),newest.slice(0,6),{favorites:false});
  }
  Player.on('statechange',()=>{
    if ($('#viewHome').classList.contains('active')) refreshHomeView();
  });

  // ===== Library View =====
  // Wiring search bar
  let searchFrame;
  const libSearchInput = $('#librarySearchInput');
  const libSearchClear = $('#librarySearchClear');
  const libSearchBar   = $('#librarySearchBar');

  libSearchInput?.addEventListener('input', () => {
    librarySearchQuery = libSearchInput.value;
    libSearchClear.hidden = !librarySearchQuery;
    const tab = $('.library-tabs .tab-btn.active')?.dataset.tab;
    if (tab !== 'playlists') {
      cancelAnimationFrame(searchFrame);
      searchFrame = requestAnimationFrame(() => { scroller.scrollTop = 0; refreshLibraryView(); });
    }
  });
  libSearchClear?.addEventListener('click', () => {
    libSearchInput.value = ''; librarySearchQuery = '';
    libSearchClear.hidden = true;
    refreshLibraryView();
  });

  async function refreshLibraryView() {
    const tab = $('.library-tabs .tab-btn.active')?.dataset.tab;
    const content = $('#libraryContent');
    $('.main-content')?.classList.toggle('playlist-open', tab === 'playlists' && !!currentPlaylistView);
    if (tab !== 'playlists' || !currentPlaylistView) { cleanupPlaylistCoverAction?.(); cleanupPlaylistScroll?.(); cleanupPlaylistSwipe?.(); }
    if (tab !== 'playlists' || !currentPlaylistView) setTheme(document.documentElement.dataset.theme || 'dark');
    // Masquer la searchbar pour les playlists
    if (libSearchBar) libSearchBar.hidden = (tab === 'playlists');
    if (tab === 'all') {
      content.innerHTML = '<div class="track-list" id="libraryTracks"></div>';
      const tracks = applySort(searchFilter(userTracks, librarySearchQuery));
      renderSortRow(content, librarySort, () => refreshLibraryView(), null, tracks);
      const c = $('#libraryTracks');
      if (!tracks.length) c.innerHTML = `<p class="empty-state">${librarySearchQuery ? 'Aucun résultat.' : 'Aucun morceau importé.'}</p>`;
      else renderTrackList(c, tracks);
    } else if (tab === 'favorites') {
      content.innerHTML = '<div class="track-list" id="libraryTracks"></div>';
      const tracks = applySort(searchFilter(userTracks.filter(t => favoriteIds.has(t.id)), librarySearchQuery));
      renderSortRow(content, librarySort, () => refreshLibraryView(), null, tracks);
      const c = $('#libraryTracks');
      if (!tracks.length) c.innerHTML = `<p class="empty-state">${librarySearchQuery ? 'Aucun résultat.' : 'Aucun favori.'}</p>`;
      else renderTrackList(c, tracks, { favorites:true });
    } else if (tab === 'playlists') {
      if (currentPlaylistView) await renderPlaylistDetail(currentPlaylistView);
      else await renderPlaylistsGrid();
    }
  }

  async function renderPlaylistsGrid() {
    const content=$('#libraryContent'), playlists=await DB.getPlaylists();
    if (currentPlaylistView || $('.library-tabs .tab-btn.active')?.dataset.tab!=='playlists') return;
    content.innerHTML='<button class="import-btn" id="createPlaylistFromLib" data-i18n>+ Nouvelle playlist</button><div class="playlists-grid"></div>';
    content.querySelector('.playlists-grid').append(...playlists.map(playlistCard));
    $('#createPlaylistFromLib').onclick=async()=>{
      const name=await askPlaylistName();
      if (!name) return;
      const pl=await DB.createPlaylist(name);
      await renderPlaylistsGrid();
      openCollection('playlists',pl.id);
    };
  }
  async function renderPlaylistDetail(plId) {
    const pl = await DB.getPlaylist(plId);
    if (currentPlaylistView !== plId) return;
    if (!pl) { currentPlaylistView = null; refreshLibraryView(); return; }
    const content = $('#libraryContent');
    const tracks = pl.trackIds.map(id => findTrack(id)).filter(Boolean);
    const totalSec = tracks.reduce((s,t) => s + (t.duration||0), 0);
    const coverSrc = playlistImage(pl);
    const safeColor = /^#[0-9a-f]{6}$/i.test(pl.coverColor) ? pl.coverColor : '#555555';
    const palette = WavePlaylistColors.fromHex(safeColor);
    const scroller = content.closest('.main-content');
    const applyPalette = colors => {
      for (const [name, channels] of Object.entries(colors)) scroller.style.setProperty(`--playlist-${name}`, channels);
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', `rgb(${colors.vivid})`);
    };
    applyPalette(palette);
    cleanupPlaylistCoverAction?.();
    cleanupPlaylistScroll?.(); cleanupPlaylistSwipe?.();

    // ⚠️ SÉCURITÉ : esc() sur pl.name, esc() sur coverSrc
    content.innerHTML = `
      <div class="playlist-compact-header" id="playlistCompactHeader">
        <button type="button" id="playlistCompactBack" aria-label="Retour aux playlists"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></button>
        <span id="playlistCompactName" translate="no"></span>
        <button class="playlist-menu-btn icon-btn" id="playlistMenuBtn" aria-label="Options de la playlist"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="4" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="20" cy="12" r="2"/></svg></button>
      </div>
      <div class="playlist-hero">
        <div class="playlist-detail-header">
          <button type="button" class="playlist-detail-cover" id="playlistCoverBtn" aria-label="Changer la pochette de la playlist">
            <img src="${esc(coverSrc)}" alt="">
            <span class="playlist-cover-overlay" data-i18n>Modifier</span>
          </button>
          <div class="playlist-detail-info">
            <div class="pl-meta">
              <h3 id="playlistNameSpan" translate="no"></h3>
              <p>${WaveI18n.trackCount(tracks.length)}${totalSec?' · '+formatTotalDuration(totalSec):''}</p>
            </div>
            <div class="playlist-detail-actions" ${tracks.length?'':'hidden'}>
              <button class="icon-btn order-shuffle" id="playlistShuffleBtn" aria-label="Lecture aléatoire"></button>
              <button class="round-play" id="playlistPlayBtn" aria-label="Lire">${playSymbol}</button>
            </div>
          </div>
        </div>
      </div>
      <div id="playlistSortZone">
        <button class="${tracks.length?'add-tracks':'import-btn'}" id="playlistAddTracksBtn" data-i18n>${tracks.length?'+ Ajouter':'+ Ajouter des morceaux'}</button>
      </div>
      <div class="track-list" id="playlistTracks"></div>`;

    $('#playlistShuffleBtn').append(btnShuffle.querySelector('svg').cloneNode(true));
    $('#playlistNameSpan').textContent = pl.name;
    $('#playlistCompactName').textContent = pl.name;

    const sorted = applySort(tracks, playlistSort);
    $('#playlistPlayBtn').onclick = () => playOrder(sorted);
    if (sorted.length) renderTrackList($('#playlistTracks'), sorted, { playlistId: plId, onRemoveFromPlaylist: () => renderPlaylistDetail(plId) });
    renderSortRow($('#playlistSortZone'), playlistSort, () => renderPlaylistDetail(plId), pl, sorted);
    const hero = content.querySelector('.playlist-hero');
    const compact = $('#playlistCompactHeader');
    const coverButton = $('#playlistCoverBtn');
    const hideCoverAction = () => coverButton.classList.remove('cover-actions-visible');
    const dismissOutside = e => {
      if (!hero.isConnected) { cleanupPlaylistCoverAction?.(); return; }
      if (!coverButton.contains(e.target)) hideCoverAction();
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    scroller.addEventListener('touchmove', hideCoverAction, { passive:true });
    scroller.addEventListener('wheel', hideCoverAction, { passive:true });
    cleanupPlaylistCoverAction = () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      scroller.removeEventListener('touchmove', hideCoverAction);
      scroller.removeEventListener('wheel', hideCoverAction);
      hideCoverAction(); cleanupPlaylistCoverAction = null;
    };
    let scrollFrame = 0, collapseAt = 1, coverEnd = 1;
    const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)');
    const name=$('#playlistNameSpan');
    const measure=()=>{
      collapseAt = name.getBoundingClientRect().bottom + scroller.scrollTop - compact.offsetHeight;
      coverEnd = Math.max(1,collapseAt-name.offsetHeight-10);
    };
    const clamp=n=>Math.min(1,Math.max(0,n));
    const paintScroll = () => {
      scrollFrame = 0;
      if (!hero.isConnected) return;
      const distance = Math.max(0, scroller.scrollTop);
      const ratio=clamp(distance/coverEnd);
      hero.style.setProperty('--hero-opacity', 1-ratio*.82);
      hero.style.setProperty('--cover-shift', reduceMotion.matches?'0px':ratio*coverEnd*.38+'px');
      hero.style.setProperty('--cover-alpha',clamp((1-ratio)*1.5));
      coverButton.inert=ratio>=1;
      compact.style.setProperty('--collapse',clamp((distance-collapseAt+24)/24));
      compact.style.setProperty('--header',clamp(distance/Math.max(1,collapseAt)));
      if (distance > 0) hideCoverAction();
    };
    const onScroll = () => {
      if (!hero.isConnected) { cleanupPlaylistScroll?.(); cleanupPlaylistSwipe?.(); return; }
      if (!scrollFrame) scrollFrame = requestAnimationFrame(paintScroll);
    };
    const sizing=new ResizeObserver(()=>{measure();onScroll();});
    for (const element of [hero,compact,scroller]) sizing.observe(element);
    measure();
    scroller.addEventListener('scroll', onScroll, { passive:true }); paintScroll();
    cleanupPlaylistScroll = () => {
      scroller.removeEventListener('scroll', onScroll);
      sizing.disconnect();
      cancelAnimationFrame(scrollFrame); cleanupPlaylistScroll = null;
    };
    if (coverSrc) {
      const cover = hero.querySelector('.playlist-detail-cover img');
      const sample = () => {
        if (!hero.isConnected) return;
        applyPalette(WavePlaylistColors.fromImage(cover, safeColor));
      };
      if (cover.complete && cover.naturalWidth) sample(); else cover.addEventListener('load', sample, { once:true });
    }
    const backToPlaylists = async (fromGesture = false) => {
      const render = async () => {
        currentPlaylistView = null;
        await refreshLibraryView();
        scroller.scrollTop = playlistGridScroll;
      };
      if (fromGesture) await render();
      else await WaveMotion.navigate(scroller, render, -1);
    };
    cleanupPlaylistSwipe = WaveMotion.edgeBack(scroller, content, () => backToPlaylists(true), () =>
      !!document.querySelector('.organizer-overlay, .sort-sheet-backdrop, .options-overlay:not([hidden]), .settings-overlay:not([hidden]), .modal-overlay:not([hidden]), .confirm-overlay:not([hidden]), .now-playing-screen:not([hidden])'),
      () => WaveMotion.swipeVisual(scroller, () => playlistGridFrame));

    $('#playlistCompactBack').addEventListener('click', () => backToPlaylists());
    $('#playlistMenuBtn').addEventListener('click', () => showPlaylistOptions(pl));
    coverButton.addEventListener('click', () => {
      // Sur écran tactile, premier appui révèle l'action ; deuxième appui ouvre Fichiers.
      // Un appui extérieur ou le moindre défilement la referme immédiatement.
      if (matchMedia('(hover: none)').matches && !coverButton.classList.contains('cover-actions-visible')) {
        coverButton.classList.add('cover-actions-visible'); return;
      }
      hideCoverAction(); playlistCoverInput.dataset.playlistId = plId; playlistCoverInput.click();
    });
    $('#playlistShuffleBtn').addEventListener('click', () => shufflePlay(tracks));
    $('#playlistAddTracksBtn').addEventListener('click', () => openPlaylistSearchModal(plId));
  }

  playlistCoverInput.addEventListener('change', async () => {
    const file = playlistCoverInput.files[0]; if (!file) return;
    const plId = playlistCoverInput.dataset.playlistId; if (!plId) return;

    // Validation type et taille pour la cover de playlist
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      showToast('Format non supporté. Utilise JPG, PNG, GIF ou WebP.');
      playlistCoverInput.value = ''; return;
    }
    if (file.size > MAX_IMAGE_SIZE) {
      showToast('Image trop volumineuse (max 5 Mo).');
      playlistCoverInput.value = ''; return;
    }

    const reader = new FileReader();
    reader.onload = async (e) => {
      const dataUrl = e.target.result;
      if (!dataUrl.startsWith('data:image/')) {
        showToast('Format d\'image invalide.'); return;
      }
      const pl = await DB.getPlaylist(plId); if (!pl) return;
      pl.coverImage = dataUrl; await DB.updatePlaylist(pl);
      showToast('Image mise à jour');
      if (currentPlaylistView === plId) renderPlaylistDetail(plId);
    };
    reader.readAsDataURL(file); playlistCoverInput.value = '';
  });

  function openPlaylistSearchModal(plId) {
    WaveMotion.open(playlistSearchModal);
    playlistSearchModal.dataset.playlistId = plId;
    playlistSearchInput.value = '';
    renderPlaylistSearchResults(plId, '');
    setTimeout(() => playlistSearchInput.focus(), 100);
  }

  let playlistQuery=0;
  async function renderPlaylistSearchResults(plId, q) {
    const rev=++playlistQuery;
    const pl=await DB.getPlaylist(plId);
    if (!pl || rev!==playlistQuery) return;
    const memberIds=new Set(pl.trackIds);
    const filtered=searchFilter(userTracks,q);
    playlistSearchResults.innerHTML = '';
    if (!filtered.length) { playlistSearchResults.innerHTML = '<p class="empty-state">Aucun morceau.</p>'; return; }
    let cursor=0;
    function page() {
      const group=filtered.slice(cursor,cursor+50);
      cursor+=group.length;
      group.forEach(track => {
      const already = memberIds.has(track.id);
      const opt = document.createElement('button');
      opt.disabled=already;
      opt.className = 'modal-track-option' + (already ? ' already-added' : '');
      const artSrc = sanitizeURL(generateArtwork(track)) || generateArtwork(track);
      // ⚠️ SÉCURITÉ : esc() sur title et artist
      opt.innerHTML = `
        <div class="track-thumb"><img src="${esc(artSrc)}" alt=""></div>
        <div class="track-meta">
          <div class="track-meta-title">${esc(track.title)}</div>
          <div class="track-meta-artist">${esc(track.artist)}</div>
        </div>
        <div class="track-add-icon">${already
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
        }</div>`;
      if (!already) {
        opt.addEventListener('click', async () => {
          opt.disabled=true;
          await DB.addTrackToPlaylist(plId, track.id);
          pl.trackIds.push(track.id);
          showToast(`"${track.title}" ajouté`);
          opt.classList.add('already-added');
          opt.querySelector('.track-add-icon').innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
          if (currentPlaylistView === plId) renderPlaylistDetail(plId);
        });
      }
      playlistSearchResults.appendChild(opt);
      });
      if(cursor<filtered.length){
        const more=document.createElement('button');
        more.className='import-btn'; more.textContent=WaveI18n.t('Voir plus');
        more.onclick=()=>{ more.remove();page(); };
        playlistSearchResults.append(more);
      }
    }
    page();
  }
  playlistSearchInput.addEventListener('input', () => {
    const plId = playlistSearchModal.dataset.playlistId; if (!plId) return;
    renderPlaylistSearchResults(plId, playlistSearchInput.value.toLowerCase().trim());
  });
  closePlaylistSearchModal.addEventListener('click', () => { WaveMotion.close(playlistSearchModal); });
  playlistSearchModal.addEventListener('click', (e) => { if (e.target === playlistSearchModal) WaveMotion.close(playlistSearchModal); });

  async function requestCorrection(track) {
    const snapshot={...track};
    if (!await showConfirm('Rechercher ce morceau et corriger son titre et son artiste ? Si nécessaire, le fichier (25 Mo maximum) sera envoyé au serveur pour reconnaissance audio. Tu pourras rétablir les informations d’origine.',{label:'Confirmer la correction',destructive:false})) return;
    const queued=await WaveIdentify.retry(snapshot,true,true);
    showToast(queued ? (navigator.onLine===false ? 'Recherche en attente de connexion' : 'Suivi dans Importer → Corrections récentes') : 'Le morceau a changé. Rouvre son menu pour réessayer.');
  }

  // This panel is derived from the state saved with each track. No second
  // history, no candidate list and no new request just for opening the page.
  function refreshImportView() {
    const details=$('#corrections'), results=$('#correctionList');
    const entries=userTracks.filter(t=>{
      const s=t.identification;
      return s && (s.manual || s.checkedAt || s.reason==='network') &&
        ['pending','matched','unavailable','unmatched'].includes(s.status);
    }).sort((a,b)=>(b.identification.checkedAt || b.importedAt || 0)-(a.identification.checkedAt || a.importedAt || 0));
    details.hidden=!entries.length;
    results.replaceChildren();
    if (!entries.length || !details.open) return;
    let offset=0;
    function page() {
      const slice=entries.slice(offset,offset+12);
      offset+=slice.length;
      for (const track of slice) {
        const state=track.identification;
        const row=document.createElement('article');
        const title=document.createElement('strong'); title.translate=false;
        title.textContent=track.title+' — '+track.artist;
        const message=document.createElement('p');
        message.textContent=state.status==='pending'
          ? WaveI18n.t(navigator.onLine===false?'Hors ligne':state.reason==='network'?'Recherche indisponible.':'Recherche en cours…')
          : state.status==='matched' ? WaveI18n.t('Identifié') : WaveI18n.t(WaveIdentify.resultMessage(track));
        row.append(title,message);
        const action=(key,fn)=>{
          const btn=document.createElement('button');
          btn.textContent=WaveI18n.t(key); btn.onclick=fn;
          row.append(btn);
        };
        if (state.status!=='matched' && (state.status!=='pending'||state.reason==='network'))
          action('Réessayer',()=>requestCorrection(track));
        action('Modifier',()=>openTrackEdit(track));
        results.append(row);
      }
      if (offset<entries.length) {
        const more=document.createElement('button');
        more.textContent=WaveI18n.t('Voir plus');
        more.onclick=()=>{ more.remove();page(); };
        results.append(more);
      }
    }
    page();
  }
  $('#corrections').addEventListener('toggle',refreshImportView);

  function refreshAllViews() {
    refreshHomeView();
    const at = $('.library-tabs .tab-btn.active');
    if (at && $('#viewLibrary').classList.contains('active')) refreshLibraryView();
    refreshImportView();
    if ($('#viewSearch').classList.contains('active') && !$('#localSearch').hidden) renderLocal();
  }

  $$('.library-tabs .tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!btn.classList.contains('active')) openCollection(btn.dataset.tab);
    });
  });

  // ===== Now Playing Screen =====
  const nowPlayingArtwork= $('#nowPlayingArtwork');
  const nowPlayingTitle  = $('#nowPlayingTitle');
  const nowPlayingArtist = $('#nowPlayingArtist');
  const nowPlayingFav    = $('#nowPlayingFav');
  const npBtnShuffle     = $('#npBtnShuffle');
  const npBtnPrev        = $('#npBtnPrev');
  const npBtnSkipBack    = $('#npBtnSkipBack');
  const npBtnPlay        = $('#npBtnPlay');
  const npBtnSkipFwd     = $('#npBtnSkipFwd');
  const npBtnNext        = $('#npBtnNext');
  const npBtnRepeat      = $('#npBtnRepeat');

  const playerBar = $('#playerBar');
  function setMiniPlayerVisible(visible) {
    playerBar.hidden = !visible;
    $('#app').classList.toggle('no-player', !visible);
  }
  WaveListening.mount(()=>ytMode ? {
    duration:ytPlayer?.getDuration?.() || 0,
    seek:seconds=>ytPlayer?.seekTo?.(seconds,true)
  } : null);
  updateRepeatButtons(repeatMode);

  // NP screen controls mirror main player
  npBtnPlay.addEventListener('click', () => btnPlay.click());
  npBtnPrev.addEventListener('click', () => btnPrev.click());
  npBtnNext.addEventListener('click', () => btnNext.click());
  npBtnShuffle.addEventListener('click', () => btnShuffle.click());
  npBtnRepeat.addEventListener('click', () => btnRepeat.click());
  function jump(seconds) {
    if (ytMode) ytPlayer?.seekTo?.(Math.max(0,(ytPlayer.getCurrentTime?.()||0)+seconds),true);
    else Player.seekRelative(seconds);
  }
  npBtnSkipBack.addEventListener('click', () => jump(-10));
  npBtnSkipFwd.addEventListener('click',  () => jump(10));

  // NP screen favorite button
  for (const button of [nowPlayingFav, playerFavorite]) button.addEventListener('click',()=>{
    const track=Player.getCurrentTrack();
    if (track) favoriteAction(track.id);
  });

  // ===== Player Events =====
  Player.on('cleared', () => {
    WaveListening.close();
    setMiniPlayerVisible(false);
  });
  Player.on('trackchange', async (track) => {
    if (!retryToast.hidden) showToast('');
    setMiniPlayerVisible(true);
    // textContent pour title et artist : sûr sans esc()
    playerTitle.textContent  = track.title;
    playerArtist.textContent = track.artist;

    // Artwork via DOM API (pas innerHTML avec données brutes)
    const img = document.createElement('img');
    img.src = sanitizeURL(generateArtwork(track)) || generateArtwork(track);
    img.alt = '';
    playerArtwork.innerHTML = '';
    playerArtwork.appendChild(img);

    // Sync NP screen if open
    nowPlayingTitle.textContent  = track.title;
    nowPlayingArtist.textContent = track.artist;
    const npImg = document.createElement('img');
    npImg.src = sanitizeURL(generateArtwork(track)) || generateArtwork(track);
    npImg.alt = '';
    nowPlayingArtwork.innerHTML = '';
    nowPlayingArtwork.appendChild(npImg);
    WaveListening.colors(npImg,track.color);

    const isFav = favoriteIds.has(track.id);
    playerFavorite.classList.toggle('active', isFav);
    playerFavorite.querySelector('svg').setAttribute('fill', isFav ? 'currentColor' : 'none');
    playerFavorite.setAttribute('aria-label', isFav ? 'Retirer des favoris' : 'Ajouter aux favoris');
    nowPlayingFav.setAttribute('aria-label', isFav ? 'Retirer des favoris' : 'Ajouter aux favoris');
    nowPlayingFav.classList.toggle('active', isFav);
    nowPlayingFav.querySelector('svg').setAttribute('fill', isFav ? 'currentColor' : 'none');

    $$('.track-item').forEach(el => {
      const isThis = el.dataset.trackId === track.id;
      el.classList.toggle('playing', isThis);
      const aw = el.querySelector('.track-artwork');
      if (!aw) return;
      const ind = aw.querySelector('.playing-indicator');
      if (isThis && !ind) aw.insertAdjacentHTML('beforeend', `<div class="playing-indicator"><div class="bars"><div class="bar"></div><div class="bar"></div><div class="bar"></div></div></div>`);
      else if (!isThis && ind) ind.remove();
    });
  });
  Player.on('error', ({message,track})=>{
    showToast(message,track ? ()=>{
      const updated=findTrack(track.id);
      if (!updated) return;
      if (!Player.choose(track.id)) playOrder([updated]);
    } : null);
  });

  // ===== Player Controls =====
  btnPlay.addEventListener('click', () => {
    if (ytMode) {
      if (ytPlayer && typeof ytPlayer.getPlayerState === 'function') {
        const s = ytPlayer.getPlayerState();
        if (s === YT.PlayerState.PLAYING) ytPlayer.pauseVideo();
        else ytPlayer.playVideo();
        return;
      }
    }

    const all = getAllTracks();

    if (!Player.getCurrentTrack() && !ytMode && all.length) {
      Player.setQueue(all, 0);
      Player.play(all[0]);
    } else {
      Player.togglePlay();
    }
  });
  btnPrev.addEventListener('click', () => {
    if (ytMode) { if (ytCurrentIndex > 0) playYouTubeVideo(ytCurrentIndex - 1); return; }
    Player.prev();
  });
  btnNext.addEventListener('click', () => {
    if (ytMode) { if (ytCurrentIndex < ytSearchResults.length - 1) playYouTubeVideo(ytCurrentIndex + 1); return; }
    Player.next();
  });
  btnSkipBack.addEventListener('click', () => jump(-10));
  btnSkipFwd.addEventListener('click',  () => jump(10));
  btnShuffle.addEventListener('click', () => {
    shuffleActive = Player.toggleShuffle();
    btnShuffle.classList.toggle('active', shuffleActive);
    npBtnShuffle.classList.toggle('active', shuffleActive);
    showToast(shuffleActive ? 'Lecture aléatoire activée' : 'Lecture aléatoire désactivée');
  });
  function updateRepeatButtons(mode) {
    const active = mode !== 'none';
    btnRepeat.classList.toggle('active', active);
    npBtnRepeat.classList.toggle('active', active);
    const base = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>`;
    const svg = mode === 'one' ? base + `<text x="12" y="16" font-size="8" fill="currentColor" text-anchor="middle" font-weight="bold">1</text></svg>` : base + `</svg>`;
    btnRepeat.innerHTML = svg;
    npBtnRepeat.innerHTML = svg;
    const label = { none:'Répétition désactivée', all:'Répéter tout', one:'Répéter un seul morceau' }[mode];
    for (const button of [btnRepeat, npBtnRepeat]) {
      button.setAttribute('aria-label', label);
      button.title = label;
    }
  }
  btnRepeat.addEventListener('click', () => {
    repeatMode = Player.toggleRepeat();
    updateRepeatButtons(repeatMode);
    showToast({ none:'Répétition désactivée', all:'Répéter tout', one:'Répéter un seul' }[repeatMode]);
  });

  // Volume
  function setVolFrac(e) {
    const r = volumeBar.getBoundingClientRect();
    const x = e.touches ? e.touches[0].clientX : e.clientX;
    const f = Math.max(0, Math.min(1, (x-r.left)/r.width));
    Player.setVolume(f); volumeFill.style.width = `${f*100}%`;
  }
  volumeBar.addEventListener('click', setVolFrac);
  volumeBar.addEventListener('touchstart', (e) => { e.preventDefault(); setVolFrac(e); }, { passive:false });
  volumeBar.addEventListener('touchmove',  (e) => { e.preventDefault(); setVolFrac(e); }, { passive:false });
  let savedVol = 1;
  btnVolume.addEventListener('click', () => {
    const v = Player.getVolume();
    if (v > 0) { savedVol = v; Player.setVolume(0); volumeFill.style.width='0%'; }
    else { Player.setVolume(savedVol); volumeFill.style.width=`${savedVol*100}%`; }
  });

  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input,textarea,button,select,[role=slider],[contenteditable=true]')) return;
    if (e.code === 'Space')     { e.preventDefault(); Player.togglePlay(); }
    if (e.code === 'ArrowLeft') { e.preventDefault(); Player.seekRelative(-5); }
    if (e.code === 'ArrowRight'){ e.preventDefault(); Player.seekRelative(5); }
  });

  // ===== File Import =====
  const importDropzone     = $('#importDropzone');
  const fileInput          = $('#fileInput');
  const importProgress     = $('#importProgress');
  const importProgressFill = $('#importProgressFill');
  const importProgressText = $('#importProgressText');

  const AUDIO_EXT = /\.(mp3|wav|ogg|flac|aac|m4a|webm|opus|mp4|mpeg|wma|wave|3gp|amr|aif|aiff|caf)$/i;
  function isAudio(file) {
    return (file.type?.startsWith('audio/') || file.type?.startsWith('video/') || AUDIO_EXT.test(file.name) || !file.type || file.type === 'application/octet-stream');
  }
  function validateAudio(blob) {
    return new Promise(resolve => {
      const url = URL.createObjectURL(blob), a = new Audio();
      a.preload = 'metadata';
      const finish=valid=>{
        clearTimeout(timeout);
        a.onloadedmetadata=a.onerror=null;
        URL.revokeObjectURL(url);
        resolve({valid,duration:Number.isFinite(a.duration)?a.duration:0});
      };
      const timeout=setTimeout(()=>finish(false),12000);
      a.onloadedmetadata=()=>finish(true);
      a.onerror=()=>finish(false);
      a.src = url;
    });
  }
  function parseName(name) {
    return WaveIdentify.name(name);
  }
  function randColor() {
    return ['#e94560','#7b2ff7','#00b4d8','#ff9800','#4caf50','#ff5722','#9c27b0','#3f51b5','#00e676','#f44336'][Math.floor(Math.random()*10)];
  }

  let importing=false;
  const summary=$('#importSummary');
  function reportImport(ok,errors) {
    summary.hidden=false;
    summary.innerHTML='<strong></strong><div class="report-actions"></div>';
    summary.querySelector('strong').textContent=WaveI18n.t('Importés')+' : '+ok+' · '+WaveI18n.t('Refusés')+' : '+errors.length;
    const actions=summary.querySelector('.report-actions');
    function action(label,fn) {
      const button=document.createElement('button');
      button.dataset.i18n=''; button.textContent=label; button.onclick=fn;
      actions.append(button);
    }
    if (ok) action('Bibliothèque',()=>openCollection());
    if (errors.length) {
      const details=document.createElement('details');
      details.innerHTML='<summary data-i18n>Détails</summary>';
      for (const {file,reason} of errors) {
        const row=document.createElement('p'); row.translate=false;
        row.textContent=file.name+' · '+WaveI18n.t(reason); details.append(row);
      }
      summary.append(details);
      action('Réessayer',()=>importFiles(errors.map(err=>err.file)));
    }
  }
  async function importFiles(files) {
    const list=Array.from(files);
    if (!list.length || importing) return 0;
    importing=true;
    const errors=[];
    let ok=0;
    $('#pickFiles').disabled=true;
    importProgress.hidden=false;
    summary.hidden=true;
    importProgressFill.style.width='0%';
    importProgressText.textContent='0 / '+list.length;
    try {
      for (const file of list) {
        try {
          if (file.size>MAX_AUDIO_SIZE) { errors.push({file,reason:'500 Mo maximum'}); continue; }
          if (!file.size) { errors.push({file,reason:'Fichier vide'}); continue; }
          if (!isAudio(file)) { errors.push({file,reason:'Format non pris en charge'}); continue; }
          const {valid,duration}=await validateAudio(file);
          if (!valid) { errors.push({file,reason:'Audio illisible'}); continue; }
          const {title,artist,album,genre,releaseYear,coverArt,tagged}=await extractAllMetadata(file);
          const meta={
            id:'user-'+Date.now()+'-'+Math.random().toString(36).slice(2,8),
            title,artist,album,duration:Math.round(duration),genre,releaseYear,color:randColor(),userImported:true,
            fileName:file.name,importedAt:Date.now(),coverArt:coverArt?.startsWith('data:image/') ? coverArt : null,
            metadataSource:tagged?'tags':'filename',
          };
          Object.assign(meta,WaveIdentify.initial(meta));
          await DB.saveUserTrack(meta,file);
          rememberTrack(meta); ok++;
        } catch (error) {
          errors.push({file,reason:error.name==='QuotaExceededError'?'Stockage insuffisant':'Échec de l’enregistrement'});
        } finally {
          const done=ok+errors.length;
          importProgressFill.style.width=(100*done/list.length)+'%';
          importProgressText.textContent=done+' / '+list.length;
        }
      }
      reportImport(ok,errors);
      if (ok) { refreshAllViews(); WaveIdentify.wake(); }
      return ok;
    } finally {
      importing=false; $('#pickFiles').disabled=false;
      importProgress.hidden=true;
    }
  }
  $('#pickFiles').onclick=()=>fileInput.click();
  fileInput.addEventListener('change', () => { if(fileInput.files.length) { importFiles(fileInput.files); fileInput.value=''; } });
  importDropzone.addEventListener('click', (e) => { if (!importing && !e.target.closest('input,button,label')) fileInput.click(); });

  // ===== Téléchargement WAVE API (utilisé depuis les résultats de recherche) =====
  function filenameFromDisposition(header, fallback) {
    if (!header) return fallback;
    const utf = header.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf) { try { return decodeURIComponent(utf[1]); } catch {} }
    const plain = header.match(/filename="?([^";]+)"?/i);
    return plain ? plain[1] : fallback;
  }

  async function downloadWaveAudio(videoId) {
    const response = await fetch(`${WAVE_API_BASE_URL}/api/download/${encodeURIComponent(videoId)}`, {
      method: 'GET', cache: 'no-store', credentials: 'omit',
      headers: { Accept: 'application/octet-stream,audio/*,video/*,*/*' },
    });
    if (!response.ok) {
      let message = `WAVE API indisponible (${response.status})`;
      try { const payload = await response.json(); if (payload?.detail) message = payload.detail; } catch {}
      throw new Error(message);
    }
    const blob = await response.blob();
    if (!blob || blob.size < 10000) throw new Error('Le fichier reçu est vide.');
    const mimeType = response.headers.get('content-type') || blob.type || 'application/octet-stream';
    const fallback = `${videoId}.${mimeType.includes('mp4') ? 'm4a' : mimeType.includes('webm') ? 'webm' : 'audio'}`;
    const fileName = filenameFromDisposition(response.headers.get('content-disposition'), fallback);
    return { blob, mimeType, fileName };
  }


  importDropzone.addEventListener('dragover', (e) => { e.preventDefault(); importDropzone.classList.add('dragover'); });
  importDropzone.addEventListener('dragleave', () => importDropzone.classList.remove('dragover'));
  importDropzone.addEventListener('drop', (e) => { e.preventDefault(); importDropzone.classList.remove('dragover'); if(e.dataTransfer.files.length) importFiles(e.dataTransfer.files); });

  // ===== YouTube =====
  const ytSearchInput      = $('#ytSearchInput');
  const ytSearchBtn        = $('#ytSearchBtn');
  const ytResultsContainer = $('#ytResults');

  let ytPlayer       = null;
  let ytAPIReady     = false;
  let ytMode         = false;
  let ytCurrentVideo = null;
  let ytSearchResults  = [];
  let ytCurrentIndex   = -1;
  let ytProgressInterval = null;

  function syncYTAPIState() {
    if (window.YT && typeof window.YT.Player === 'function') {
      ytAPIReady = true;
      return true;
    }
    return false;
  }

  function ensureYTAPIScript() {
    if (syncYTAPIState()) return;

    const alreadyThere = document.querySelector('script[data-yt-iframe-api]');
    if (alreadyThere) return;

    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.dataset.ytIframeApi = '1';
    document.head.appendChild(s);
  }

  window.onYouTubeIframeAPIReady = () => {
    ytAPIReady = true;
  };

  window.addEventListener('pageshow', () => {
    syncYTAPIState();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      syncYTAPIState();
    }
  });

  const WAVE_API_BASE_URL = 'https://wave-docker.onrender.com';
  const canSaveYouTubeOffline = /Android/i.test(navigator.userAgent);

  function getVideoId(item) {
    if (item.videoId) return item.videoId;
    if (!item.url) return null;
    try { return new URLSearchParams(item.url.split('?')[1]).get('v'); } catch { return null; }
  }

  function fetchWithTimeout(url, opts={}, ms=15000) {
    try { const u = new URL(url); if (u.protocol !== 'https:') return Promise.reject(new Error('HTTPS requis')); }
    catch { return Promise.reject(new Error('URL invalide')); }
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), ms);
    return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(t));
  }

  async function searchYouTube(q) {
    const url = new URL('/api/search', WAVE_API_BASE_URL);
    url.searchParams.set('query', q.slice(0, 200)); url.searchParams.set('limit', '12');
    const response = await fetchWithTimeout(url.toString(), { cache: 'no-store', credentials: 'omit', headers: { Accept: 'application/json' } }, 30000);
    if (!response.ok) throw new Error(`WAVE API indisponible (${response.status})`);
    const payload = await response.json();
    return (payload.results || []).filter(x => x.videoId).map(x => ({
      type: 'stream', videoId: x.videoId, url: `/watch?v=${x.videoId}`, title: x.title || '',
      uploaderName: x.artist || (x.artists || []).map(a => a.name || a).filter(Boolean).join(', '),
      thumbnail: x.thumbnail || x.thumbnails?.at(-1)?.url || '', duration: x.durationSeconds || 0,
    }));
  }

  async function playYouTubeVideo(index) {
    const item = ytSearchResults[index]; if (!item) return;
    const videoId = getVideoId(item);
    if (!videoId) { showToast('Vidéo indisponible'); return; }
    if (!canSaveYouTubeOffline || !syncYTAPIState()) {
      // Le lecteur YouTube caché est peu fiable sur iOS : ouvrir la page officielle.
      window.open(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, '_blank', 'noopener,noreferrer');
      showToast('Lecture ouverte sur YouTube');
      return;
    }
    // ⚠️ SÉCURITÉ : Sanitiser le thumbnail avant utilisation
    const rawThumb = item.thumbnail || '';
    const thumb = sanitizeURL(rawThumb) || '';

    ytCurrentIndex = index;
    ytCurrentVideo = { videoId, title:item.title||'', artist:item.uploaderName||'', thumbnail:thumb };
    ytMode = true;
    document.body.classList.add('video-mode');
    WaveListening.progress(0,0,true);
    nowPlayingTitle.textContent=ytCurrentVideo.title;
    nowPlayingArtist.textContent=ytCurrentVideo.artist;
    const cover=new Image();
    cover.alt=''; cover.src=thumb || generateArtwork(ytCurrentVideo);
    nowPlayingArtwork.replaceChildren(cover);
    playerArtwork.replaceChildren(cover.cloneNode());
    WaveListening.colors(cover);
    Player.pause();
    setMiniPlayerVisible(true);

    // textContent pour title et artist : sûr
    playerTitle.textContent  = item.title || '';
    playerArtist.textContent = item.uploaderName || '';

    WaveListening.state(false);
    playerFavorite.style.display = 'none';
    $$('.yt-result-item').forEach(el => el.classList.remove('yt-playing'));
    const el = document.querySelector(`.yt-result-item[data-index="${index}"]`);
    if (el) el.classList.add('yt-playing');

    // L'iframe YouTube est prioritaire pour la lecture simple (pas de téléchargement).
    // Le téléchargement reste disponible via les boutons « Sauvegarder » et « Télécharger ».
    showToast('Lecture via YouTube...');
    playYouTubeIFrame(videoId, index);
  }

  function playYouTubeIFrame(videoId, index) {
    stopYTProgress();
    syncYTAPIState();

    if (ytPlayer && typeof ytPlayer.loadVideoById === 'function') {
      ytPlayer.loadVideoById(videoId);
      setTimeout(() => {
        try { ytPlayer.playVideo(); } catch (_) {}
      }, 150);
    } else {
      const container = document.getElementById('ytPlayerContainer');
      const old = document.getElementById('ytPlayer');
      if (old) old.remove();
      const div = document.createElement('div');
      div.id = 'ytPlayer';
      container.appendChild(div);
      if (!ytAPIReady && !syncYTAPIState()) { showToast('YouTube API non prête'); return; }
      ytPlayer = new YT.Player('ytPlayer', {
        height: '1',
        width: '1',
        videoId,
        playerVars: {
          autoplay: 1,
          controls: 0,
          playsinline: 1,
          disablekb: 1,
          origin: window.location.origin
        },
        events: {
          onReady: (e) => {
            try {
              e.target.playVideo();
              setTimeout(() => {
                try { e.target.playVideo(); } catch (_) {}
              }, 250);
            } catch (_) {}
          },
          onStateChange: onYTStateChange
        },
      });
    }
    startYTProgress();
    updateYTMediaSession();
  }

  function onYTStateChange(event) {
    if (!ytMode) return;
    if (event.data === YT.PlayerState.PLAYING) { WaveListening.state(true); startYTProgress(); }
    else if (event.data === YT.PlayerState.PAUSED) { WaveListening.state(false); stopYTProgress(); }
    else if (event.data === YT.PlayerState.ENDED) {
      if (ytCurrentIndex < ytSearchResults.length-1) playYouTubeVideo(ytCurrentIndex+1);
      else { WaveListening.state(false); stopYTProgress(); }
    }
  }
  function startYTProgress() {
    stopYTProgress();
    ytProgressInterval = setInterval(() => {
      if (!ytPlayer || typeof ytPlayer.getCurrentTime !== 'function') return;
      const ct = ytPlayer.getCurrentTime(), dur = ytPlayer.getDuration();
      if (dur > 0) WaveListening.progress(ct,dur);
    }, 500);
  }
  function stopYTProgress() { if(ytProgressInterval){clearInterval(ytProgressInterval);ytProgressInterval=null;} }

  function updateYTMediaSession() {
    if (!ytCurrentVideo || !('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: ytCurrentVideo.title, artist: ytCurrentVideo.artist,
      artwork: ytCurrentVideo.thumbnail ? [{ src:ytCurrentVideo.thumbnail, sizes:'320x180', type:'image/jpeg' }] : [],
    });
    navigator.mediaSession.setActionHandler('previoustrack', () => btnPrev.click());
    navigator.mediaSession.setActionHandler('nexttrack',     () => btnNext.click());
    navigator.mediaSession.setActionHandler('seekbackward',  (d) => Player.seekRelative(-(d && d.seekOffset ? d.seekOffset : 10)));
    navigator.mediaSession.setActionHandler('seekforward',   (d) => Player.seekRelative(d && d.seekOffset ? d.seekOffset : 10));
  }

  function exitYTMode() {
    ytMode = false; ytCurrentVideo = null;
    document.body.classList.remove('video-mode');
    if (!Player.getCurrentTrack()) setMiniPlayerVisible(false);
    stopYTProgress();
    if (ytPlayer && typeof ytPlayer.stopVideo === 'function') ytPlayer.stopVideo();
    playerFavorite.style.display = '';
    $$('.yt-result-item').forEach(el => el.classList.remove('yt-playing'));
  }

  /**
   * Rendu des résultats YouTube.
   * ⚠️ SÉCURITÉ : esc() sur title, channel, thumbnails sanitisées
   */
  function renderYTResults(items) {
    ytSearchResults = items;
    if (!items.length) { ytResultsContainer.innerHTML = '<p class="empty-state">Aucun résultat.</p>'; return; }
    ytResultsContainer.innerHTML = items.map((item,i) => {
      const videoId = getVideoId(item);
      // ⚠️ SÉCURITÉ : Sanitiser l'URL du thumbnail externe
      const thumb = sanitizeURL(item.thumbnail||'') || '';
      const saved = userTracks.some(t => t.youtubeId===videoId);
      const isPlaying = ytCurrentVideo?.videoId===videoId;
      return `<div class="yt-result-item${isPlaying?' yt-playing':''}" data-index="${i}">
        <div class="yt-result-thumb">
          ${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy">` : ''}
          <div class="yt-play-overlay"><svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg></div>
        </div>
        <div class="yt-result-info">
          <div class="yt-result-title">${esc(item.title||'')}</div>
          <div class="yt-result-channel">${esc(item.uploaderName||'')}</div>
        </div>
        <div class="yt-result-actions">
          ${canSaveYouTubeOffline ? `<button class="yt-save-btn${saved?' yt-saved':''}" data-index="${i}" title="${saved?'Déjà sauvegardé':'Sauvegarder hors-ligne'}" aria-label="${saved?'Déjà sauvegardé':'Sauvegarder hors ligne'}">
            ${saved ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>'
                    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>'}
          </button>` : `<a class="yt-save-btn yt-external-btn" href="https://www.youtube.com/watch?v=${encodeURIComponent(videoId || '')}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir sur YouTube" title="Ouvrir sur YouTube">↗</a>`}
          <button class="yt-copy-btn" data-index="${i}" title="Copier le lien" aria-label="Copier le lien YouTube">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          </button>
        </div>
      </div>`;
    }).join('');

    ytResultsContainer.querySelectorAll('.yt-result-item').forEach(el => {
      el.addEventListener('click', (e) => { if(e.target.closest('.yt-save-btn,.yt-copy-btn')) return; playYouTubeVideo(parseInt(el.dataset.index)); });
    });
    ytResultsContainer.querySelectorAll('button.yt-save-btn:not(.yt-saved)').forEach(btn => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); saveYouTubeOffline(parseInt(btn.dataset.index), btn); });
    });
    ytResultsContainer.querySelectorAll('.yt-copy-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const videoId = getVideoId(ytSearchResults[parseInt(btn.dataset.index)]);
        if (!videoId) { showToast('Lien introuvable'); return; }
        // ⚠️ SÉCURITÉ : Construction sûre de l'URL YouTube (encodeURIComponent)
        const ytUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
        try { await navigator.clipboard.writeText(ytUrl); btn.classList.add('yt-copied'); setTimeout(()=>btn.classList.remove('yt-copied'),1000); showToast('Lien copié'); }
        catch { showToast('Impossible de copier'); }
      });
    });
  }

  async function saveYouTubeOffline(index, btn) {
    const item = ytSearchResults[index]; if (!item) return;
    const videoId = getVideoId(item);
    const thumb = sanitizeURL(item.thumbnail || '') || '';
    if (!videoId) { showToast('Identifiant YouTube manquant'); return; }
    if (userTracks.some(t => t.youtubeId === videoId)) { showToast('Déjà dans la bibliothèque'); return; }
    btn.classList.add('yt-saving'); btn.innerHTML = '<div class="spinner"></div>'; btn.disabled = true;
    try {
      showToast('Téléchargement via WAVE API...');
      const { blob, mimeType, fileName } = await downloadWaveAudio(videoId);
      const { duration } = await validateAudio(blob);
      let title = item.title || 'Titre inconnu'; let artist = item.uploaderName || 'Artiste inconnu';
      const dm = title.match(/^(.+?)\s*[-–—]\s*(.+)$/); if (dm) { artist = dm[1].trim(); title = dm[2].trim(); }
      const ext = fileName.includes('.') ? fileName.split('.').pop() : (mimeType.includes('mp4') ? 'm4a' : 'webm');
      const meta = {
        id: `yt-${videoId}-${Date.now()}`, title, artist, album: '', duration: Math.round(duration || 0),
        genre: '', color: randColor(), userImported: true, fileName: `${videoId}.${ext}`,
        importedAt: Date.now(), coverArt: thumb || null, youtubeId: videoId,
      };
      await DB.saveUserTrack(meta, blob); rememberTrack(meta);
      btn.classList.remove('yt-saving'); btn.classList.add('yt-saved');
      btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
      showToast(`"${meta.title}" sauvegardé`); refreshAllViews();
    } catch (err) {
      btn.classList.remove('yt-saving'); btn.disabled = false;
      btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
      showToast(`Erreur : ${(err.message || 'Échec').slice(0, 80)}`);
    }
  }

  // Keep the local and online fields independent: typing in one never submits the other.
  let youtubeRequest=0, localRequest=0, localFrame, linkReady=false;
  const localQuery=$('#localQuery');
  async function renderLocal() {
    const revision=++localRequest;
    const q=localQuery.value.trim();
    const tracks=searchFilter(userTracks,q);
    const lists=await DB.getPlaylists();
    if (revision!==localRequest || $('#localSearch').hidden || q!==localQuery.value.trim()) return;
    const matches=lists.filter(pl=>transliterate(pl.name).includes(transliterate(q)));
    $('#localLists').replaceChildren(...matches.map(playlistCard));
    $('#localStatus').textContent=tracks.length || matches.length ? '' : WaveI18n.t(q?'Aucun résultat.':'Aucun morceau importé.');
    const host=$('#localTracks');
    if (tracks.length) renderTrackList(host,tracks,{favorites:false});
    else {
      listPainters.delete(host); host.replaceChildren(); host.style.paddingBlock='';
    }
  }
  localQuery.addEventListener('input',()=>{
    cancelAnimationFrame(localFrame);
    localFrame=requestAnimationFrame(()=>{scroller.scrollTop=0; renderLocal();});
  });
  for (const tabs of $$('.source-tabs')) {
    const controls=tabs.querySelectorAll('button');
    for (const button of controls) button.onclick=()=>{
      for (const choice of controls) {
        const selected=choice===button;
        choice.setAttribute('aria-pressed',String(selected));
        document.getElementById(choice.getAttribute('aria-controls')).hidden=!selected;
      }
      scroller.scrollTop=0;
      const panel=button.getAttribute('aria-controls');
      if (panel==='audioLinkForm' && !linkReady) {
        linkReady=true; WaveAudioImport.init(WAVE_API_BASE_URL,importFiles);
      }
      if (panel==='localSearch') {
        youtubeRequest++;
        if (ytResultsContainer.querySelector('.yt-loading')) ytResultsContainer.replaceChildren();
        renderLocal();
      }
    };
  }
  const ytStatus=$('#ytStatus');
  ytSearchInput.addEventListener('input',()=>{
    youtubeRequest++;
    ytResultsContainer.replaceChildren();
    ytStatus.textContent='Ouvrir sur YouTube';
    if (!ytMode) ytSearchResults=[];
  });
  async function doYTSearch() {
    const q=ytSearchInput.value.trim();
    if (!q) { ytSearchInput.focus(); return; }
    ytSearchInput.blur();
    const request=++youtubeRequest;
    if (canSaveYouTubeOffline) ensureYTAPIScript();
    ytResultsContainer.innerHTML='<div class="yt-loading"><div class="spinner"></div></div>';
    ytStatus.textContent='Recherche en cours…';
    try {
      const results=await searchYouTube(q);
      if (request!==youtubeRequest || q!==ytSearchInput.value.trim()) return;
      ytStatus.textContent=canSaveYouTubeOffline ? 'YouTube' : 'Ouvrir sur YouTube';
      renderYTResults(results);
    } catch {
      if (request!==youtubeRequest) return;
      ytStatus.textContent='Recherche indisponible.';
      ytResultsContainer.innerHTML='<button class="import-btn" data-i18n>Réessayer</button>';
      ytResultsContainer.firstChild.onclick=doYTSearch;
    }
  }
  ytSearchBtn.addEventListener('click', doYTSearch);
  ytSearchInput.addEventListener('keydown', (e) => { if(e.key==='Enter'){e.preventDefault();doYTSearch();} });

  // ===== Service Worker =====
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('./sw.js'); }
    catch(e) { /* SW optionnel — échec silencieux */ }
  }

  // ===== Init =====
  async function refreshIdentifiedTrack(updated) {
    const previous=findTrack(updated.id);
    const resultArrived=updated.identification?.manual && updated.identification.checkedAt &&
      updated.identification.checkedAt!==previous?.identification?.checkedAt;
    if(previous) Object.assign(previous,updated);
    const current=Player.getCurrentTrack();
    if(current?.id===updated.id) {
      Object.assign(current,updated);
      playerTitle.textContent=nowPlayingTitle.textContent=updated.title;
      playerArtist.textContent=nowPlayingArtist.textContent=updated.artist;
      Player.updateMediaMetadata(current);
    }
    // Update just the labels: a background response must not rebuild a scrolling playlist.
    $$('.track-item').forEach(row=>{if(row.dataset.trackId===updated.id){
      row.querySelector('.track-title').textContent=updated.title;
      row.querySelector('.track-artist').textContent=updated.artist;
    }});
    if(optionsOverlay.dataset.context==='track' && optionsOverlay.dataset.trackId===String(updated.id)) {
      optionsTitle.textContent=updated.title;optionsArtist.textContent=updated.artist;
      if(!WaveIdentify.canIdentify(updated)) optionsList.querySelectorAll('.options-item').forEach(button=>{
        if(button.dataset.identifyAction==='true')button.remove();
      });
    }
    if ($('#viewImport').classList.contains('active')) refreshImportView();
    if ($('#resumeCard')?.dataset.trackId===updated.id) {
      $('#resumeCard strong').textContent=updated.title;
      $('#resumeCard .resume-copy > span').textContent=updated.artist;
    }
    if(resultArrived) showToast(WaveIdentify.resultMessage(updated));
  }
  window.addEventListener('wave:language-changed',()=>{
    refreshAllViews();
    WaveListening.state(ytMode ? btnPlay.classList.contains('is-playing') : Player.getIsPlaying());
  });
  syncYTAPIState();
  await loadUserTracks();
  await WaveIdentify.init(DB,WAVE_API_BASE_URL,refreshIdentifiedTrack,extractAllMetadata);
  await loadProfilePicture();
  refreshHomeView();
  volumeFill.style.width = `${Player.getVolume()*100}%`;
})();
