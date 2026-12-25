// All gestures on the players share one axis lock. Scrubbers and buttons
// keep their native pointer and keyboard behaviour.
const WaveListening = (() => {
  const $ = id => document.getElementById(id);
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const panel = $('nowPlayingScreen'), mini = $('playerBar'), sheet = $('queueSheet');
  let transition, active = false, lastSave = 0;
  let external = () => null;

  function slide(open, from) {
    const start = from ?? (panel.hidden ? innerHeight : panel.getBoundingClientRect().top);
    transition?.cancel();
    active = open;
    panel.hidden = false;
    $('app').inert = open;
    const finish = () => {
      panel.hidden = !open;
      panel.style.transform = '';
      if (open) $('nowPlayingClose').focus({preventScroll:true});
      else if (!mini.hidden) $('expandPlayer').focus({preventScroll:true});
    };
    if (reduce() || !panel.animate) return finish();
    const end = open ? 0 : innerHeight;
    panel.style.transform = 'translateY('+end+'px)';
    transition = panel.animate([{transform:'translateY('+start+'px)'},{transform:panel.style.transform}],
      {duration:Math.min(320,135+Math.abs(start-end)*.23),easing:'cubic-bezier(.2,.82,.22,1)'});
    transition.onfinish = finish;
  }

  function gestures(host, opening) {
    let drag = null, suppress = 0;
    host.addEventListener('dragstart',e=>e.preventDefault());
    host.addEventListener('click', e => {
      if (e.detail && performance.now()<suppress) { e.preventDefault(); e.stopImmediatePropagation(); }
    },true);
    host.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button || e.target.closest('input,button:not(#expandPlayer),.progress-bar')) return;
      e.target.setPointerCapture(e.pointerId);
      drag = {id:e.pointerId,x:e.clientX,y:e.clientY,start:performance.now()};
    });
    host.addEventListener('pointermove', e => {
      if (drag?.id !== e.pointerId) return;
      const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
      if (!drag.axis) {
        if (Math.max(Math.abs(dx),Math.abs(dy)) < 8) return;
        drag.axis = Math.abs(dx)>Math.abs(dy) ? 'x' : 'y';
        if (drag.axis==='y') {
          transition?.cancel();
          panel.style.transform=opening?'translateY(100%)':'none';
          panel.hidden=false;
        }
      }
      suppress=performance.now()+400;
      if (drag.axis==='x') {
        if (!reduce()) $('nowPlayingArtwork').style.transform='translateX('+Math.max(-90,Math.min(90,dx*.5))+'px)';
      } else {
        drag.offset = Math.max(0,Math.min(innerHeight,(opening ? innerHeight : 0)+dy));
        if (!reduce()) panel.style.transform='translateY('+drag.offset+'px)';
      }
    });
    function settle(e) {
      if (drag?.id!==e.pointerId) return;
      const d=drag; drag=null;
      if (!d.axis) return;
      suppress=performance.now()+350;
      const dx=e.clientX-d.x, dy=(e.clientY-d.y)*(opening?-1:1);
      const ended=e.type==='pointerup';
      if (d.axis==='x') {
        const art=$('nowPlayingArtwork');
        if (!reduce() && art.animate) art.animate([{transform:art.style.transform || 'none'},{transform:'none'}],{duration:180});
        art.style.transform='';
        if (ended && Math.abs(dx)>54) $(dx<0?'btnNext':'btnPrev').click();
      } else {
        const commit = ended && (dy>innerHeight*.19 || (dy>35 && dy/(performance.now()-d.start)>.5));
        slide(commit ? opening : !opening,d.offset);
      }
    }
    for (const name of ['pointerup','pointercancel','lostpointercapture']) host.addEventListener(name,settle);
  }
  function queue() {
    const host=$('queueItems'), items=Player.upcoming();
    host.replaceChildren();
    if (!items.length) host.textContent=WaveI18n.t('Fin de la file');
    let index=0;
    function more() {
      const stop=Math.min(index+40,items.length);
      for (;index<stop;index++) {
        const track=items[index], row=document.createElement('button');
        row.translate=false;
        const img=new Image(); img.alt=''; img.loading='lazy'; img.src=generateArtwork(track);
        const title=document.createElement('span'); title.textContent=track.title;
        const artist=document.createElement('small'); artist.textContent=track.artist;
        title.append(artist); row.append(img,title);
        row.onclick=()=>{ sheet.close(); Player.choose(track.id); };
        host.append(row);
      }
      if (index<items.length) {
        const next=document.createElement('button');
        next.textContent=WaveI18n.t('Voir plus');
        next.onclick=()=>{next.remove(); more();};
        host.append(next);
      }
    }
    more();
  }
  function save() {
    const track=Player.getCurrentTrack();
    if (!track?.id || external()) return;
    const {currentTime,duration}=Player.position();
    if (!duration || !Number.isFinite(duration)) return;
    lastSave=Date.now();
    const seconds=duration-currentTime>3 ? Math.floor(currentTime) : 0;
    try { localStorage.setItem('wave.resume',JSON.stringify({id:track.id,seconds})); } catch {}
  }
  function resume() {
    try {
      const record=JSON.parse(localStorage.getItem('wave.resume'));
      if (typeof record?.id==='string' && Number.isFinite(record.seconds) && record.seconds>=0) return record;
    } catch {}
  }
  const bars=['progressBar','npProgressBar'].map(id=>{
    const bar=$(id), range=bar.querySelector('input'), miniBar=id==='progressBar';
    const current=$(miniBar?'currentTime':'npCurrentTime'), total=$(miniBar?'totalTime':'npTotalTime');
    const fill=bar.querySelector('.progress-fill');
    const preview=document.createElement('output');
    preview.hidden=true;
    bar.append(preview);
    function paint(frac,duration) {
      const clock=formatDuration(frac*duration);
      fill.style.width=frac*100+'%';
      current.textContent=clock;
      total.textContent=formatDuration(duration);
      range.setAttribute('aria-valuetext',clock+' / '+total.textContent);
      preview.textContent=clock;
      preview.style.left='clamp(24px,'+frac*100+'%,100% - 24px)';
    }
    range.oninput=()=>{
      const f=range.valueAsNumber/1000;
      paint(f,(external()||Player.position()).duration);
      preview.hidden=false;
    };
    range.onchange=()=>{
      const f=range.valueAsNumber/1000;
      const video=external();
      if (video) video.seek(f*video.duration);
      else Player.seek(f);
      preview.hidden=true;
    };
    range.onpointercancel=range.onblur=()=>{
      preview.hidden=true;
      if (!external()) {
        const {currentTime,duration}=Player.position();
        paint(duration ? currentTime/duration : 0,duration);
      }
    };
    range.onpointerup=()=>requestAnimationFrame(()=>{preview.hidden=true;});
    return (time,duration,reset)=>{
      if (reset) preview.hidden=true;
      if (!preview.hidden) return;
      range.disabled=!duration;
      const f=duration ? Math.min(1,time/duration) : 0;
      range.value=f*1000;
      paint(f,duration);
    };
  });
  function progress(time,duration,reset=false) {
    for (const update of bars) update(time,duration,reset);
  }
  function colors(img,fallback) {
    const apply=palette=>{
      for (const [k,v] of Object.entries(palette)) panel.style.setProperty('--np-'+k,v);
    };
    apply(WavePlaylistColors.fromHex(fallback));
    const read=()=>{if (img.isConnected) apply(WavePlaylistColors.fromImage(img,fallback));};
    if (img.complete) read();
    else img.addEventListener('load',read,{once:true});
  }

  function state(playing) {
    for (const id of ['btnPlay','npBtnPlay']) {
      $(id).classList.toggle('is-playing', playing);
      $(id).setAttribute('aria-label',WaveI18n.t(playing?'Pause':'Lire'));
    }
    document.body.classList.toggle('audio-playing', playing);
  }
  function close() {
    if (sheet.open) sheet.close();
    if (active || !panel.hidden) slide(false);
  }
  function mount(getVideo) {
    external=getVideo;
    gestures(mini,true); gestures(panel,false);
    $('expandPlayer').onclick=()=>slide(true);
    $('nowPlayingClose').onclick=close;
    $('openQueue').onclick=()=>{queue(); sheet.showModal(); sheet.scrollTop=0;};
    $('queueClose').onclick=()=>sheet.close();
    sheet.onclick=e=>{if(e.target===sheet && e.clientY<sheet.getBoundingClientRect().top)sheet.close();};
    document.addEventListener('keydown',e=>{if(e.key==='Escape' && active && !sheet.open)close();});
    Player.on('trackchange',()=>{
      progress(0,0,true);
      if (sheet.open) queue();
      lastSave=0;
    });
    Player.on('timeupdate',({currentTime,duration})=>{
      if (external()) return;
      progress(currentTime,duration);
      if (Date.now()-lastSave>=5000) save();
    });
    Player.on('statechange',({playing})=>{
      if (external()) return;
      state(playing);
      if (!playing) save();
    });
    Player.on('shufflechange',({shuffle})=>{
      for (const id of ['btnShuffle','npBtnShuffle']) $(id).setAttribute('aria-pressed',String(shuffle));
    });
    window.addEventListener('pagehide',save);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)save();});
  }
  return { mount,close,progress,colors,resume,state };
})();
