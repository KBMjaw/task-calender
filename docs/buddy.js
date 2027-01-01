'use strict';
/* Task Buddy: a small animated companion. The app tells it what happened with
   Buddy.emit(event, details); it never reads or changes tasks itself.
   The character is an SVG rig: every frame, each joint moves towards the pose
   of the current state, so states blend into each other. */

const Buddy = (() => {
  const DEFAULTS = { on: true, party: true, chocolate: true, sound: false, level: 'normal' };
  const LEVELS = { minimal: { move: 0.5, rain: 0.35 }, normal: { move: 1, rain: 1 }, expressive: { move: 1.35, rain: 1.7 } };
  const PRIORITY = { idle: 0, reminder: 1, greeting: 2, encourage: 2, success: 3, victory: 4 };
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const read = (k, or) => { try { return JSON.parse(localStorage.getItem(k)) ?? or; } catch { return or; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full: not worth an error */ } };

  let who = null;      // { id, name, admin }
  let info = {};       // { open, late, home, busy }
  let settings = { ...DEFAULTS };
  let seen = [];       // rewards already given, so none is given twice
  let layer, button, bubble, svg, canvas, parts;

  /* ---------- Character ---------- */

  const ART = `<svg viewBox="0 0 240 300" aria-hidden="true">
  <defs>
    <linearGradient id="bd-hood" x2="0" y2="1"><stop stop-color="#3f6cf0"/><stop offset="1" stop-color="#1f45c4"/></linearGradient>
    <linearGradient id="bd-gold" x2="1" y2="1"><stop stop-color="#ffe9a0"/><stop offset=".5" stop-color="#f3b937"/><stop offset="1" stop-color="#c98512"/></linearGradient>
    <linearGradient id="bd-hair" x2="0" y2="1"><stop stop-color="#333a55"/><stop offset=".6" stop-color="#171a28"/></linearGradient>
    <radialGradient id="bd-iris" cy=".75"><stop stop-color="#d99a3d"/><stop offset="1" stop-color="#5b3413"/></radialGradient>
  </defs>
  <ellipse data-p="shadow" cx="120" cy="288" rx="46" ry="7" fill="#0b1433" opacity=".2"/>
  <g data-p="all">
    <g data-p="legL"><path d="M91 214h27v48H93z" fill="#46547f"/><path d="M93 256h24v14c0 14 0 17-8 17H87c-8 0-9-7-4-13 4-5 9-8 10-18z" fill="#fff" stroke="#aab4cf" stroke-width="2"/><path d="M82 281h34" stroke="#f3b937" stroke-width="5" stroke-linecap="round"/></g>
    <g data-p="legR"><path d="M122 214h27l-2 48h-25z" fill="#46547f"/><path d="M147 256h-24v14c0 14 0 17 8 17h22c8 0 9-7 4-13-4-5-9-8-10-18z" fill="#fff" stroke="#aab4cf" stroke-width="2"/><path d="M124 281h34" stroke="#f3b937" stroke-width="5" stroke-linecap="round"/></g>
    <g data-p="torso">
      <path d="M84 168c6-14 66-14 72 0l7 53c0 9-86 9-86 0z" fill="url(#bd-hood)"/>
      <path d="M78 217c10 6 74 6 84 0l1 7c-8 8-78 8-86 0z" fill="#1a389f"/>
      <path d="M100 199h40l9 19c-14 4-44 4-58 0z" fill="#1f42b5"/>
      <path d="M100 199l-9 19M140 199l9 19" stroke="#7c9cff" stroke-width="2" stroke-linecap="round"/>
      <path d="M80 164c2-26 78-26 80 0-6 18-74 18-80 0z" fill="#1a389f"/><path d="M108 140h24v20c-4 7-20 7-24 0z" fill="#f2c3a8"/>
      <path d="M109 175v20M131 175v17" stroke="url(#bd-gold)" stroke-width="3.500" stroke-linecap="round"/>
      <path d="M144 182l1.900 3.900 4.300.6-3.100 3 .7 4.300-3.800-2-3.800 2 .7-4.300-3.100-3 4.300-.6z" fill="url(#bd-gold)"/>
      <g data-p="medal"><path d="M104 166l16 30 16-30" fill="none" stroke="#e0485a" stroke-width="7"/><circle cx="120" cy="203" r="15" fill="url(#bd-gold)" stroke="#a86a08" stroke-width="2"/><path d="M120 193l3 6.200 6.800 1-4.900 4.800 1.200 6.700-6.100-3.200-6.100 3.200 1.200-6.700-4.900-4.800 6.800-1z" fill="#fff6d0"/></g>
    </g>
    <g data-p="head">
      <path class="bd-rim" d="M57 112C49 70 67 36 104 30c-3-7 1-15 9-19 0 8 6 13 16 15 38 2 63 38 55 86 3 13-1 25-10 32l-7-13-9 17H82l-9-17-7 13c-9-7-13-19-9-32z"/>
      <path d="M57 112C49 70 67 36 104 30c-3-7 1-15 9-19 0 8 6 13 16 15 38 2 63 38 55 86 3 13-1 25-10 32l-7-13-9 17H82l-9-17-7 13c-9-7-13-19-9-32z" fill="url(#bd-hair)"/>
      <path d="M70 100c0-26 22-38 50-38s50 12 50 38c0 33-22 53-50 53s-50-20-50-53z" fill="#ffe0ca"/>
      <ellipse data-p="blushL" cx="84" cy="129" rx="9" ry="5" fill="#ff8f8f"/><ellipse data-p="blushR" cx="156" cy="129" rx="9" ry="5" fill="#ff8f8f"/>
      ${[['L', 98], ['R', 142]].map(([side, x]) => `<g data-p="eye${side}"><ellipse cx="${x}" cy="113" rx="11" ry="14" fill="#fff"/>
        <g data-p="look${side}"><ellipse cx="${x}" cy="114" rx="8.500" ry="11.500" fill="url(#bd-iris)"/><ellipse cx="${x}" cy="114" rx="4" ry="6" fill="#1a1010"/><circle cx="${x + 3}" cy="108" r="3.200" fill="#fff"/><circle cx="${x - 3}" cy="119" r="1.700" fill="#fff"/></g>
        <path d="M${x - 12} 107q12-15 24 0" fill="none" stroke="#171a28" stroke-width="4" stroke-linecap="round"/></g>
        <path data-p="shut${side}" d="M${x - 10} 116q10-14 20 0" fill="none" stroke="#171a28" stroke-width="4" stroke-linecap="round"/>
        <path data-p="brow${side}" d="M${x - 8} 93q8-5 16 0" fill="none" stroke="#171a28" stroke-width="3" stroke-linecap="round"/>`).join('')}
      <path d="M120 122v2" stroke="#e5a58c" stroke-width="2.500" stroke-linecap="round"/>
      <path data-p="mouth" stroke="#8a3434" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
      <path data-p="bangs" d="M65 106C60 62 88 40 121 40c35 0 60 24 54 66-4-9-9-15-16-21-1 7-4 11-9 15 0-9-4-17-10-23-4 11-13 17-26 20 5-6 6-12 5-19-10 10-21 16-33 16-1 5-5 9-11 11-4 0-7-1-10-5z" fill="url(#bd-hair)"/>
      <path d="M83 62c8-9 18-13 30-14M127 48c8 1 14 4 19 8" fill="none" stroke="#7583b5" stroke-width="4" stroke-linecap="round" opacity=".8"/>
      <path d="M58 106C56 14 184 14 182 106" fill="none" stroke="#5a6896" stroke-width="10"/><path d="M61 90C68 24 172 24 179 90" fill="none" stroke="url(#bd-gold)" stroke-width="2.500"/>
      ${[45, 175].map(x => `<rect x="${x}" y="90" width="20" height="40" rx="10" fill="#5a6896"/><rect x="${x + 4}" y="97" width="12" height="26" rx="6" fill="none" stroke="url(#bd-gold)" stroke-width="3"/>`).join('')}
      <g data-p="crown"><path d="M88 40l-7-31 20 13L120-4l19 26 20-13-7 31c-18-7-46-7-64 0z" fill="url(#bd-gold)" stroke="#a86a08" stroke-width="2.500" stroke-linejoin="round"/><circle cx="120" cy="24" r="5" fill="#e0485a"/><circle cx="100" cy="28" r="3.500" fill="#4f8cff"/><circle cx="140" cy="28" r="3.500" fill="#4f8cff"/></g>
    </g>
    ${[['L', 88, 1], ['R', 152, -1]].map(([side, x, flip]) => `<g data-p="arm${side}"><path d="M${x} 174v32" stroke="#2a54d8" stroke-width="21" stroke-linecap="round"/>
      <g data-p="fore${side}"><path d="M${x} 206v20" stroke="#3260e6" stroke-width="19" stroke-linecap="round"/><path d="M${x - 9} 228h18" stroke="#f3b937" stroke-width="4" stroke-linecap="round"/>
        <g data-p="hand${side}" fill="#ffe0ca" stroke="#e5a58c" stroke-width="1.500">
          <g data-p="open${side}"><path d="M${x - 9} 237v13M${x - 3} 239v16M${x + 3} 239v16M${x + 9} 237v13" stroke="#ffe0ca" stroke-width="6" stroke-linecap="round"/><path d="M${x + 9 * flip} 237l${7 * flip} 4" stroke="#ffe0ca" stroke-width="6" stroke-linecap="round"/><circle cx="${x}" cy="237" r="10.500" stroke="none"/></g>
          <circle data-p="fist${side}" cx="${x}" cy="237" r="11"/>
          <g data-p="thumb${side}"><path d="M${x} 236v-19" stroke="#ffe0ca" stroke-width="8.500" stroke-linecap="round"/><rect x="${x - 11}" y="227" width="22" height="20" rx="8"/><path d="M${x - 6} 234h11M${x - 6} 240h11" fill="none" stroke-linecap="round"/></g>
          <g data-p="point${side}"><path d="M${x} 238v20" stroke="#ffe0ca" stroke-width="7" stroke-linecap="round"/><circle cx="${x}" cy="237" r="10.500"/></g>
        </g></g></g>`).join('')}
    <g data-p="bar"><g transform="rotate(14 206 128)"><rect x="190" y="96" width="32" height="48" rx="4" fill="#6b3a1c"/><path d="M194 100h11v11h-11zM207 100h11v11h-11zM194 113h11v11h-11zM207 113h11v11h-11z" fill="#8a4d28"/><path d="M187 126l6-5 6 5 7-5 7 5 6-5 6 5v26h-38z" fill="url(#bd-gold)"/></g></g>
  </g>
  <g data-p="trophy"><g transform="translate(120 -46)"><path d="M-27-26h-17c0 24 11 34 25 35M27-26h17c0 24-11 34-25 35" fill="none" stroke="url(#bd-gold)" stroke-width="7"/><path d="M-30-34h60c0 34-9 53-24 58v10h13v11h-38V34h13V24c-15-5-24-24-24-58z" fill="url(#bd-gold)" stroke="#a86a08" stroke-width="2.500" stroke-linejoin="round"/><path d="M0-22l5 10 11 1.600-8 7.800 1.900 11L0 3.200l-9.900 5.200 1.900-11-8-7.800 11-1.600z" fill="#fff6d0"/><path d="M-21-27c1 14 4 26 9 34" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".7"/></g></g>
  </svg>`;

  /* ---------- Poses ---------- */

  // Angles in degrees. `a` lifts an arm outwards, `b` bends the elbow outwards.
  const REST = { x: 0, y: 0, tilt: 0, squash: 0, turn: 1, breath: 0, head: 0, headY: 0, aL: 14, bL: -12, aR: 14, bR: -12, wrist: 0,
    legL: 0, legR: 0, eye: 1, happy: 0, lookX: 0, lookY: 0, brow: 0, smile: 0.5, open: 0, blush: 0.35, trophy: 0, crown: 0, medal: 0, bar: 0 };
  const { sin, cos, abs, PI, max, min } = Math;
  const wave = (t, perSecond) => sin(t * PI * 2 * perSecond);

  // Blinks at uneven times, now and then twice.
  function blink(t) {
    const p = t % 7.3;
    return [1.9, 4.6, 4.95].some(at => p > at && p < at + 0.13) ? 0.06 : 1;
  }
  const alive = (t, m) => ({ breath: wave(t, 0.28) * m, eye: blink(t), head: wave(t, 0.09) * 2.5 * m });

  const POSES = {
    idle: (t, m) => {
      const look = t % 13; // looks around, then nods along to the music
      const music = look > 8 ? 1 : 0;
      return { ...alive(t, m), x: wave(t, 0.11) * 2 * m, tilt: wave(t, 0.11) * 1.2 * m, aL: 14 + wave(t, 0.28) * 3 * m, aR: 14 + wave(t, 0.28) * 3 * m,
        lookX: look > 3 && look < 4.4 ? -3 : look > 5 && look < 6.4 ? 3 : 0, headY: music * abs(wave(t, 0.8)) * 3 * m, happy: 0, smile: 0.5 + music * 0.3 };
    },
    greeting: (t, m) => ({ ...alive(t, m), tilt: -2, head: 5 + wave(t, 0.8) * 3 * m, aR: 108, bR: 38 + wave(t, 1.7) * 26 * max(m, 0.7), aL: 20, bL: -24,
      y: -abs(wave(t, 0.85)) * 4 * m, smile: 1, open: 0.55, brow: -3, blush: 0.6, hand: 'open' }),
    encourage: (t, m) => ({ ...alive(t, m), tilt: 2, head: -5 + wave(t, 1) * 2 * m, headY: max(0, wave(t, 1)) * 4 * m, aR: 66, bR: 62 + wave(t, 1) * 5 * m, aL: 48, bL: -100,
      smile: 1, open: 0.25, happy: t % 2.6 > 1.7 ? 1 : 0, brow: -2, blush: 0.6, hand: 'thumb' }),
    success: (t, m) => {
      const hop = abs(sin(t * PI * 1.55)), clap = 0.5 + 0.5 * cos(t * PI * 2 * 3.1);
      return { y: -hop * 36 * m, squash: (hop < 0.25 ? 0.25 - hop : 0) * 0.4 * m, legL: hop * 16 * m, legR: hop * 16 * m, head: wave(t, 0.77) * 5 * m,
        aL: 40, aR: 40, bL: -124 + clap * 42, bR: -124 + clap * 42, happy: t % 1.9 > 0.6 ? 1 : 0, smile: 1, open: 0.9, brow: -4, blush: 0.9, hand: 'open', live: true };
    },
    victory: (t, m) => {
      const beat = t * 2, side = sin(beat * PI), step = floorEven(beat) ? 1 : -1, spin = t % 2.5;
      return { x: side * 13 * m, y: -abs(sin(beat * PI)) * 13 * m, tilt: side * 7 * m, head: -side * 9 * m, turn: spin > 1.95 && m > 0.6 ? cos((spin - 1.95) / 0.55 * PI * 2) : 1,
        aL: step > 0 ? 142 : 62, bL: step > 0 ? 18 : 58, aR: step > 0 ? 62 : 142, bR: step > 0 ? 58 : 18, legL: max(0, side) * 22 * m, legR: max(0, -side) * 22 * m,
        happy: t % 2 > 0.7 ? 1 : 0, smile: 1, open: 1, brow: -4, blush: 1, hand: 'open', live: true };
    },
    reminder: (t, m) => ({ ...alive(t, m), tilt: 2, head: 8 + wave(t, 0.5) * 3 * m, aR: 80, bR: 78 + wave(t, 1.3) * 9 * m, aL: 48, bL: -100, lookX: -2, smile: 0.8, open: 0.2, brow: -3, blush: 0.5, hand: 'point' }),
  };
  function floorEven(n) { return Math.floor(n) % 2 === 0; }

  const pose = { ...REST };
  let state = 'idle', prop = '', clock = 0, stateAt = 0, endAt = Infinity, last = 0, frame = 0, calmTimer = 0;

  const spin = (el, deg, x, y) => parts[el].setAttribute('transform', `rotate(${deg.toFixed(2)} ${x} ${y})`);
  const visible = (el, on) => { if (parts[el].shown !== on) { parts[el].shown = on; parts[el].style.display = on ? '' : 'none'; } };

  function paint(target, ease) {
    for (const k in REST) {
      const to = target[k] ?? REST[k];
      // Jumps, dance steps and turns follow exactly; the rest glides.
      const exact = ease === 1 || k === 'turn' || k === 'eye' || (target.live && (k === 'y' || k === 'squash') && clock - stateAt > 0.15);
      pose[k] += (to - pose[k]) * (exact ? 1 : ease);
    }
    const p = pose, hand = target.hand || 'fist', squeeze = 1 - p.squash;
    parts.all.setAttribute('transform', `translate(${(120 + p.x).toFixed(2)} ${(285 + p.y).toFixed(2)}) rotate(${p.tilt.toFixed(2)}) scale(${(p.turn * (2 - squeeze)).toFixed(3)} ${squeeze.toFixed(3)}) translate(-120 -285)`);
    parts.shadow.setAttribute('rx', (46 + p.y * 0.4).toFixed(1));
    parts.torso.setAttribute('transform', `translate(120 224) scale(${(1 + p.breath * 0.012).toFixed(4)} ${(1 + p.breath * 0.022).toFixed(4)}) translate(-120 -224)`);
    parts.head.setAttribute('transform', `translate(0 ${(p.headY - p.breath * 1.4).toFixed(2)}) rotate(${p.head.toFixed(2)} 120 152)`);
    spin('legL', p.legL, 104, 216); spin('legR', -p.legR, 136, 216);
    spin('armL', p.aL, 88, 174); spin('foreL', p.bL, 88, 206);
    spin('armR', -p.aR, 152, 174); spin('foreR', -p.bR, 152, 206);
    // A thumb stays upright whatever the arm does.
    spin('handR', hand === 'thumb' ? p.aR + p.bR : 0, 152, 237);
    for (const h of ['open', 'fist', 'thumb', 'point']) {
      visible(h + 'R', h === hand);
      visible(h + 'L', h === (hand === 'open' ? 'open' : 'fist'));
    }
    const shut = p.happy > 0.5;
    for (const [side, x] of [['L', 98], ['R', 142]]) {
      visible('eye' + side, !shut); visible('shut' + side, shut);
      parts['eye' + side].setAttribute('transform', `translate(0 ${(115 * (1 - p.eye)).toFixed(2)}) scale(1 ${p.eye.toFixed(3)})`);
      parts['look' + side].setAttribute('transform', `translate(${p.lookX.toFixed(2)} ${p.lookY.toFixed(2)})`);
      spin('brow' + side, 0, x, 93);
      parts['brow' + side].setAttribute('transform', `translate(0 ${p.brow.toFixed(2)})`);
      parts['blush' + side].setAttribute('opacity', p.blush.toFixed(2));
    }
    const w = 7 + p.smile * 5, top = 134, deep = 3 + p.smile * 5;
    parts.mouth.setAttribute('d', p.open < 0.12 ? `M${120 - w} ${top}Q120 ${top + deep} ${120 + w} ${top}` : `M${120 - w} ${top}Q120 ${top + 2} ${120 + w} ${top}Q${120 + w * 0.6} ${top + deep + p.open * 10} 120 ${top + deep + p.open * 10}Q${120 - w * 0.6} ${top + deep + p.open * 10} ${120 - w} ${top}Z`);
    parts.mouth.setAttribute('fill', p.open < 0.12 ? 'none' : '#c4484f');
    for (const [name, x, y] of [['trophy', 120, 0], ['crown', 120, 40], ['medal', 120, 166], ['bar', 206, 150]]) {
      visible(name, p[name] > 0.02);
      const s = p[name] * (name === 'trophy' ? 1 + wave(clock, 0.9) * 0.04 : 1), up = name === 'trophy' || name === 'bar' ? wave(clock, 0.7) * 4 : 0;
      if (p[name] > 0.02) parts[name].setAttribute('transform', `translate(${name === 'bar' ? 18 : x} ${(y + up).toFixed(2)}) scale(${s.toFixed(3)}) translate(${-x} ${-y})`);
    }
  }

  const amount = () => LEVELS[settings.level] || LEVELS.normal;
  function target() {
    const t = POSES[state](state === 'idle' ? clock : clock - stateAt, amount().move);
    if (prop) t[prop] = 1;
    return t;
  }

  // One loop for the character and the falling sweets. It stops completely
  // when the tab is hidden, and its clock stops with it.
  function tick(now) {
    const dt = min(0.05, (now - last) / 1000 || 0);
    last = now; clock += dt;
    if (clock >= endAt) rest();
    paint(target(), 1 - Math.exp(-dt * 13));
    if (rain.length) drawRain(dt);
    frame = requestAnimationFrame(tick);
  }
  function wake() {
    cancelAnimationFrame(frame); frame = 0;
    if (!layer || layer.hidden || document.hidden) return;
    if (calm.matches) { paint({ ...REST, ...still() }, 1); return; }
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  // With reduced motion each state is one held pose.
  const still = () => ({ ...POSES[state](state === 'idle' ? 0 : 0.35, 0), y: 0, x: 0, tilt: 0, squash: 0, legL: 0, legR: 0, turn: 1, eye: 1, ...(prop && { [prop]: 1 }) });

  function play(next, seconds, { say = '', gift = '', party = false } = {}) {
    if (!layer || layer.hidden) return false;
    if (state !== 'idle' && PRIORITY[next] < PRIORITY[state]) return false;
    state = next; prop = gift; stateAt = clock; endAt = clock + seconds;
    layer.dataset.state = next;
    layer.classList.toggle('party', party);
    speak(say);
    place();
    clearTimeout(calmTimer);
    if (calm.matches) calmTimer = setTimeout(rest, seconds * 1000);
    wake();
    return true;
  }
  function rest() {
    state = 'idle'; prop = ''; endAt = Infinity;
    layer.dataset.state = 'idle';
    layer.classList.remove('party');
    speak('');
    if (rain.length && calm.matches) stopRain();
    place();
    if (calm.matches) wake();
  }
  function speak(text) {
    bubble.classList.toggle('show', !!text);
    if (text) bubble.textContent = text; // kept while fading out
  }

  /* ---------- Chocolate, stars and confetti ---------- */

  let rain = [], pen = null, sprites = null, ratio = 1, slow = 0;

  function sprite(w, h, draw) {
    const c = document.createElement('canvas');
    c.width = w * 2; c.height = h * 2;
    const g = c.getContext('2d');
    g.scale(2, 2); draw(g, w, h);
    return c;
  }
  function gold(g, w, h) {
    const fill = g.createLinearGradient(0, 0, w, h);
    fill.addColorStop(0, '#ffeeb0'); fill.addColorStop(0.5, '#f3b937'); fill.addColorStop(1, '#c98512');
    return fill;
  }
  function starPath(g, x, y, r, inner, points) {
    g.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const a = i * PI / points - PI / 2, d = i % 2 ? r * inner : r;
      g.lineTo(x + cos(a) * d, y + sin(a) * d);
    }
    g.closePath();
  }
  const makeSprites = () => ({
    chocolate: sprite(38, 60, (g, w, h) => {
      g.fillStyle = '#5d3116'; g.beginPath(); g.roundRect(3, 1, w - 6, h - 4, 4); g.fill();
      for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) {
        const x = 6 + c * 13.5, y = 4 + r * 12;
        g.fillStyle = '#7d4523'; g.fillRect(x, y, 12, 10);
        g.fillStyle = '#a4663b'; g.fillRect(x, y, 12, 2); g.fillRect(x, y, 2, 10);
      }
      g.fillStyle = gold(g, w, h); g.beginPath(); g.moveTo(1, 31);
      for (let i = 1; i <= 6; i++) g.lineTo(1 + i * 6, i % 2 ? 26 : 31);
      g.lineTo(w - 1, h - 1); g.lineTo(1, h - 1); g.fill();
      g.fillStyle = '#c23a4b'; g.fillRect(1, 39, w - 2, 11);
      g.fillStyle = '#fff3c9'; starPath(g, w / 2, 44.500, 4, 0.45, 5); g.fill();
    }),
    star: sprite(34, 34, (g, w, h) => { g.fillStyle = gold(g, w, h); g.strokeStyle = '#a86a08'; g.lineWidth = 1.2; g.lineJoin = 'round'; starPath(g, 17, 18, 15, 0.48, 5); g.fill(); g.stroke(); }),
    sparkle: sprite(20, 20, g => { g.fillStyle = '#ffdf7a'; starPath(g, 10, 10, 9.500, 0.2, 4); g.fill(); g.fillStyle = '#fff'; starPath(g, 10, 10, 5, 0.25, 4); g.fill(); }),
    ...Object.fromEntries(['#4f7cff', '#f3b937', '#ff7f96', '#43c59e'].map((color, i) => ['confetti' + i, sprite(8, 12, g => { g.fillStyle = color; g.beginPath(); g.roundRect(0, 0, 8, 12, 2); g.fill(); })])),
  });

  let unit = 1; // how much larger than normal the app is drawn on this screen
  function sizeCanvas() {
    unit = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    ratio = min(devicePixelRatio || 1, 2);
    canvas.width = innerWidth * ratio; canvas.height = innerHeight * ratio;
  }
  function pour(big, seconds) {
    if (calm.matches || !settings.party || rain.length > 300) return;
    sprites ??= makeSprites();
    if (!rain.length) { canvas.hidden = false; pen = canvas.getContext('2d'); sizeCanvas(); }
    const wide = min(1.4, max(0.6, innerWidth / unit / 1000)), many = amount().rain * (big ? 1.7 : 1) * wide;
    const add = (kind, count, size, fall) => {
      for (let i = 0; i < min(70, Math.round(count * many)); i++) {
        const delay = Math.random() * (seconds - 2.4);
        rain.push({ img: sprites[kind === 'confetti' ? 'confetti' + i % 4 : kind], kind, size: unit * size * (0.75 + Math.random() * 0.5) * (big ? 1.15 : 1),
          x: Math.random() * innerWidth, y: -70 * unit, vy: fall * (0.8 + Math.random() * 0.4) * max(0.75, innerHeight / 850), sway: 10 + Math.random() * 25, phase: Math.random() * 7,
          angle: Math.random() * 7, spin: (Math.random() - 0.5) * 5, flip: 2 + Math.random() * 3, age: -delay, life: seconds - delay });
      }
    };
    if (settings.chocolate) add('chocolate', 15, 1, 330);
    add('star', 12, 1, 260);
    add('confetti', 24, 1, 230);
    for (let i = 0; i < Math.round(18 * many); i++) { // sparkles twinkle where they are
      const delay = Math.random() * (seconds - 1);
      rain.push({ img: sprites.sparkle, kind: 'sparkle', size: unit * (0.7 + Math.random()), x: Math.random() * innerWidth, y: Math.random() * innerHeight * 0.85, vy: 0, sway: 0, phase: 0, angle: 0, spin: 1, flip: 0, age: -delay, life: 0.9 });
    }
  }
  function drawRain(dt) {
    // On a slow device, half of the small pieces are dropped.
    slow = dt > 0.03 ? slow + 1 : max(0, slow - 1);
    if (slow > 12) { rain = rain.filter((p, i) => p.kind === 'chocolate' || i % 2); slow = 0; }
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen.clearRect(0, 0, innerWidth, innerHeight);
    rain = rain.filter(p => (p.age += dt) < p.life && p.y < innerHeight + 80 * unit);
    for (const p of rain) {
      if (p.age < 0) continue;
      p.y += p.vy * dt; p.angle += p.spin * dt;
      const twinkle = p.kind === 'sparkle', left = p.life - p.age, s = p.size * (twinkle ? sin(p.age / p.life * PI) : 1);
      // Turning over in the air: chocolate and stars show their side for a moment.
      const flat = p.flip ? cos(p.age * p.flip + p.phase) : 1, face = p.kind === 'chocolate' ? 0.55 + 0.45 * abs(flat) : flat;
      const a = cos(p.angle), b = sin(p.angle);
      pen.globalAlpha = min(1, left * 2);
      pen.setTransform(a * s * face * ratio, b * s * face * ratio, -b * s * ratio, a * s * ratio, (p.x + sin(p.age * 2 + p.phase) * p.sway) * ratio, p.y * ratio);
      pen.drawImage(p.img, -p.img.width / 4, -p.img.height / 4, p.img.width / 2, p.img.height / 2);
    }
    if (!rain.length) stopRain();
  }
  function stopRain() { rain = []; canvas.hidden = true; canvas.width = canvas.height = 0; }

  /* ---------- Sound, off unless chosen ---------- */

  let audio = null;
  function chime(notes) {
    if (!settings.sound) return;
    try {
      audio ??= new (window.AudioContext || window.webkitAudioContext)();
      audio.resume();
      notes.forEach((hz, i) => {
        const o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + 0.02 + i * 0.11;
        o.type = 'triangle'; o.frequency.value = hz;
        g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.07, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
        o.connect(g).connect(audio.destination); o.start(at); o.stop(at + 0.55);
      });
    } catch { /* no sound on this device */ }
  }

  /* ---------- Words ---------- */

  const recent = {};
  // Never repeats a line until the others in its group were used.
  function pick(group, lines) {
    const used = recent[group] ??= read('buddyLines:' + group, []);
    const fresh = lines.map((l, i) => i).filter(i => !used.includes(i));
    const pool = fresh.length ? fresh : lines.map((l, i) => i).filter(i => i !== used.at(-1) || lines.length === 1);
    const i = pool[Math.floor(Math.random() * pool.length)];
    recent[group] = fresh.length ? [...used, i] : [i];
    write('buddyLines:' + group, recent[group]);
    return lines[i];
  }
  const first = () => who.name.trim().split(/\s+/)[0];
  const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const partOfDay = () => { const h = new Date().getHours(); return h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : 'Good evening'; };
  const names = list => list.length < 3 ? list.join(' and ') : `${list[0]}, ${list[1]} and ${count(list.length - 2, 'other')}`;
  const SPAN = { daily: "today's", weekly: "this week's", monthly: "this month's" };
  const PERIOD = { daily: 'today', weekly: 'this week', monthly: 'this month' };

  function doneLine({ type, done, total }) {
    const left = total - done, n = first();
    if (left === 1) return pick('lastOne', [`Just one more task to finish ${SPAN[type]} goals!`, `So close, ${n}! Only one task left ${PERIOD[type]}.`, `Great work, ${n}! One more and you have finished ${SPAN[type]} tasks.`]);
    const lines = [`Great work, ${n}!`, 'One step closer to your goal!', `Nicely done, ${n}!`, `That's another one finished. Well done, ${n}!`];
    if (total) lines.push(`${done} of ${total} done ${PERIOD[type]}. Keep it up!`);
    if (total && done * 2 >= total) lines.push("You're making great progress. Keep going!");
    if (settings.chocolate && settings.party && !calm.matches) lines.push("Here's a chocolate for your hard work!", `Chocolate time, ${n}! You earned it.`);
    return pick('done', lines);
  }
  const allLine = type => pick('all-' + type, {
    daily: ["Amazing! All today's tasks are completed.", `You did it, ${first()}! Today's tasks are all done.`, `${first()}, today's trophy is yours!`],
    weekly: [`This week's tasks are all done, ${first()}! Here's your medal.`, `A full week finished. Superb, ${first()}!`],
    monthly: [`The whole month's tasks are done! Take a bow, ${first()}.`, `Month complete! This crown is for you, ${first()}.`],
  }[type]);
  function chatLine() {
    const n = first(), { open = 0, today } = info;
    if (who.admin) return pick('chat-admin', today?.total ? [`The team has finished ${today.done} of ${today.total} daily tasks today.`, `Your team is moving, ${n}! ${today.done} of ${today.total} done today.`, `Hi ${n}! Tap the bell on the Team page to see today's progress.`]
      : [`Hi ${n}! I will cheer when your team finishes its tasks.`, `Ready when you are, ${n}!`]);
    if (!open) return pick('chat-free', [`All clear, ${n}! Enjoy the moment.`, `Nothing is waiting for you, ${n}. Well done!`, 'Everything is done. High five!']);
    if (open === 1) return pick('chat-one', [`Just one more task, ${n}. You can do it!`, 'One task to go. The finish line is right there!']);
    return pick('chat', [`You can do it, ${n}!`, `${count(open, 'task')} to go. Take them one at a time.`, `I'm cheering for you, ${n}!`, 'Small steps finish big days.', `Pick the easiest one first, ${n}. It gets you moving!`]);
  }

  /* ---------- Events from the app ---------- */

  const isNew = key => !seen.includes(key);
  function remember(...keys) { seen = [...new Set([...seen, ...keys])].slice(-400); write('buddySeen:' + who.id, seen); }

  const GIFTS = { daily: ['trophy', 5], weekly: ['medal', 4.6], monthly: ['crown', 5] };
  function celebrate(type, say, sound) {
    const [gift, seconds] = GIFTS[type];
    if (!settings.party) return play('encourage', 4, { say });
    play('victory', seconds, { say, gift, party: true });
    pour(true, seconds); chime(sound || [523, 659, 784, 1047, 784, 1047]);
  }

  const EVENTS = {
    // The dashboard was opened. Says hello once per visit, not on each refresh.
    open() {
      const key = 'buddyHello:' + who.id;
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
      const { open = 0 } = info, n = first();
      play('greeting', 4, { say: `${partOfDay()}, ${n}! ` + (who.admin ? pick('hello-admin', ["Let's see how the team is doing.", 'Have a great day with your team.'])
        : open ? pick('hello', [`${count(open, 'task')} on your list. Let's go!`, "Ready to start? I'm with you.", `Let's finish ${count(open, 'task')} together.`]) : 'You are all caught up.') });
    },
    // The server has saved a tick. { key, type, done, total, period, current }
    'task-done'(d) {
      const goal = `${d.type}|${d.period}|${d.total}`, all = d.current && d.total > 0 && d.done >= d.total && isNew(goal), again = !isNew(d.key);
      remember(d.key, ...(all ? [goal] : []));
      if (all) return celebrate(d.type, allLine(d.type));
      if (again || !settings.party) return play('encourage', 3, { say: again ? '' : doneLine(d) });
      // While a big celebration is running, this one joins it.
      if (!play('success', 3.8, { say: doneLine(d), gift: settings.chocolate ? 'bar' : '', party: true })) return;
      pour(false, 3.8); chime([659, 784, 1047]);
    },
    // Real results of the team, for admins. [{ key, type, name, everyone }]
    team(list) {
      const fresh = list.filter(a => isNew(a.key));
      if (!fresh.length) return;
      remember(...fresh.map(a => a.key));
      const type = ['daily', 'weekly', 'monthly'].find(t => fresh.some(a => a.type === t && a.everyone)) || ['monthly', 'weekly', 'daily'].find(t => fresh.some(a => a.type === t));
      const mine = fresh.filter(a => a.type === type);
      if (mine.some(a => a.everyone)) return celebrate(type, pick('team-' + type, [`The whole team finished ${SPAN[type]} tasks!`, `Wonderful, ${first()}! Everyone has completed ${SPAN[type]} tasks.`]));
      const say = `${names(mine.map(a => a.name))} finished ${SPAN[type]} tasks!`;
      if (!settings.party) return play('encourage', 4, { say });
      if (play('success', 4.2, { say, gift: settings.chocolate ? 'bar' : '', party: true })) { pour(false, 4.2); chime([659, 784, 1047]); }
    },
    remind() {
      const { open = 0, late = 0, today } = info;
      if (who.admin || !open) return;
      if (late) return play('reminder', 5, { say: `${first()}, yesterday's ${late === 1 ? 'task' : 'tasks'} can still be ticked today.` });
      play('reminder', 5, { say: today?.total - today?.done === 1 ? "Just one more task to finish today's goals!"
        : pick('remind', [`${count(open, 'task')} waiting for you, ${first()}. Shall we do one now?`, `A little reminder, ${first()}: ${count(open, 'task')} still open.`, 'Finished something? Tick it here and I will celebrate!']) });
    },
  };
  function emit(name, details) {
    if (who && settings.on && layer) EVENTS[name](details);
  }

  let pokes = 0;
  function poke() {
    if (state !== 'idle') return;
    pokes++;
    const { open = 0 } = info;
    if (!who.admin && !open && info.today?.total) play('victory', 3, { say: chatLine() });
    else play(pokes % 3 === 0 ? 'greeting' : 'encourage', 3.6, { say: chatLine() });
  }

  /* ---------- Place on the screen ---------- */

  const CONTROLS = '#app :is(button, a, input, select, label, [data-act], li, td, th, h1, h2, h3, p, dl, .stat, .card)';
  // The resting place is free when nothing of the page is under it. If not, the
  // character ducks to the bottom edge and lets every tap through.
  function place() {
    if (!layer || layer.hidden) return;
    const r = layer.querySelector('.buddy-home').getBoundingClientRect();
    let free = true;
    for (let i = 0; i <= 3 && free; i++) for (let j = 0; j <= 4 && free; j++) {
      const x = r.left + 4 + (r.width - 8) * i / 3, y = r.top + 6 + (r.height - 10) * j / 4;
      free = !document.elementsFromPoint(x, y).some(el => el.matches(CONTROLS));
    }
    layer.classList.toggle('duck', !free);
    button.tabIndex = free ? 0 : -1;
  }
  let placing = 0;
  const placeSoon = () => { if (!placing) placing = requestAnimationFrame(() => { placing = 0; place(); }); };

  function build() {
    layer = document.createElement('div');
    layer.id = 'buddy'; layer.dataset.state = 'idle';
    layer.innerHTML = `<div class="buddy-home"><p class="buddy-say" role="status"></p><button type="button" class="buddy-body" aria-label="Task Buddy. Tap for a message">${ART}</button></div>`;
    canvas = document.createElement('canvas');
    canvas.id = 'buddy-rain'; canvas.hidden = true; canvas.setAttribute('aria-hidden', 'true');
    document.body.append(layer, canvas);
    button = layer.querySelector('button'); bubble = layer.querySelector('.buddy-say'); svg = layer.querySelector('svg');
    parts = Object.fromEntries([...svg.querySelectorAll('[data-p]')].map(el => [el.dataset.p, el]));
    button.addEventListener('click', poke);
    addEventListener('scroll', placeSoon, { passive: true });
    addEventListener('resize', () => { if (rain.length) sizeCanvas(); placeSoon(); });
    document.addEventListener('visibilitychange', wake);
    calm.addEventListener('change', () => { stopRain(); rest(); wake(); });
    // A friendly reminder now and then, never while something else is going on.
    setInterval(() => { if (!document.hidden && state === 'idle' && info.home && !info.busy?.()) emit('remind'); }, 12 * 60000);
  }

  // Called after each redraw. `user` is null on the login page.
  let remindSoon = 0;
  function update(user, details = {}) {
    if (user?.id !== who?.id) {
      clearTimeout(remindSoon);
      settings = { ...DEFAULTS, ...(user && read('buddy:' + user.id, {})) };
      seen = user ? read('buddySeen:' + user.id, []) : [];
      if (user && !layer) build();
      if (layer) { stopRain(); if (state !== 'idle') rest(); }
      if (user) remindSoon = setTimeout(() => { if (!document.hidden && state === 'idle' && info.home && !info.busy?.()) emit('remind'); }, 45000);
    }
    who = user; info = details;
    show();
  }
  function show() {
    const on = !!who && settings.on;
    document.body.classList.toggle('has-buddy', on);
    if (!layer) return;
    const change = layer.hidden === on;
    layer.hidden = !on;
    if (!on) { stopRain(); cancelAnimationFrame(frame); frame = 0; state = 'idle'; return; }
    if (change || !frame) wake();
    placeSoon();
  }
  function set(key, value) {
    settings[key] = value;
    write('buddy:' + who.id, settings);
    if (key === 'on') { if (value) { show(); play('greeting', 3, { say: `Hi ${first()}! I'm back.` }); } else { rest(); show(); } }
    else if (key === 'sound') chime([659, 880]);
    else if (value && settings.on) play('encourage', 2.5, { say: key === 'level' ? 'Like this?' : 'Got it!' });
    if (!settings.party || !settings.chocolate) stopRain();
  }
  // The one button in the header: the character with all its celebrations.
  function turn(on) {
    if (on) Object.assign(settings, { party: true, chocolate: true });
    set('on', on);
  }
  // A look at the celebration from the settings, without any task.
  function preview() {
    if (!settings.on) return;
    if (state !== 'idle') rest();
    if (!settings.party) return play('encourage', 3.5, { say: `Great work, ${first()}!` });
    play('success', 3.8, { say: 'This is how we celebrate!', gift: settings.chocolate ? 'bar' : '', party: true });
    pour(false, 3.8); chime([659, 784, 1047]);
  }

  return { update, emit, set, turn, preview, get settings() { return settings; }, get debug() { return { state, prop, seen, running: !!frame, pieces: rain.length, kinds: [...new Set(rain.map(p => p.kind))], pose: { ...pose } }; } };
})();
