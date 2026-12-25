/**
 * WAVE — Track helpers (artwork generation, duration formatting)
 * Artwork contains only validated colours and numeric geometry.
 */

function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function generateArtwork(track) {
  if (track.coverArt) return track.coverArt;
  // A repeatable motif for every writing system, including emoji and RTL.
  const color = /^#[a-f0-9]{6}$/i.test(track.color) ? track.color : '#38768a';
  let seed = 0;
  for (const c of String(track.id || track.title || 'wave')) seed = (seed*31 + c.codePointAt(0)) >>> 0;
  const angle = seed % 145 - 72, shift = seed % 38 - 18;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 160 160">
    <defs>
      <linearGradient id="a" x2="0.9" y2="1"><stop stop-color="#081225"/><stop offset=".52" stop-color="${color}"/><stop offset="1" stop-color="#ffdc99"/></linearGradient>
      <linearGradient id="b" x2="1" y2=".6"><stop stop-color="#c5ffff"/><stop offset="1" stop-color="#fff5c3"/></linearGradient>
    </defs>
    <rect width="160" height="160" fill="url(#a)"/>
    <g transform="rotate(${angle} 80 80)" stroke="url(#b)" fill="none" stroke-width="1.25">
      ${Array.from({length:18},(_,i)=>`<ellipse cx="${80+shift-i*.45}" cy="${66+i*1.6}" rx="${17+2.55*i}" ry="${31+3.8*i}" opacity="${.91-i*.025}"/>`).join('')}
    </g></svg>`;
  return 'data:image/svg+xml;base64,' + btoa(svg);
}
