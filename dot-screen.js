// The dot-matrix screen. Draws from the "bell:render" event of view.js; needs dot-letters.js first.
// Nothing runs on requestAnimationFrame while idle. The digits are drawn once per change; the wave repaints single columns.
(() => {
  const contrast = matchMedia('(forced-colors:active)');
  let LIT, OFF, ORANGE;
  // As rgb: given the same name again, a canvas keeps the colour of the previous theme
  function systemColour(name) {
    const probe = document.body.appendChild(document.createElement('i')); probe.style.cssText = `forced-color-adjust:none;color:${name}`;
    const { color } = getComputedStyle(probe); probe.remove(); return color;
  }
  function pickColours() { [LIT, OFF, ORANGE] = contrast.matches ? ['CanvasText', 'GrayText', 'Highlight'].map(systemColour) : ['#ECE8E1', '#3A3733', '#FF7A2A'] }
  pickColours();
  const COLUMNS = 72, STEP_MS = 700, RING_MS = 5000;
  const WORDS = { idle: 'СЛЕДВАЩ ЗВЪНЕЦ', tomorrow: 'УТРЕ В', snoozed: 'ОТЛОЖЕН ДО' };
  const reduced = matchMedia('(prefers-reduced-motion:reduce)');
  const el = (name) => document.querySelector(`[data-face="${name}"]`);

  // canvas at device resolution, cleared
  function open(cv) {
    const d = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight, W = Math.round(w * d), H = Math.round(h * d);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H }
    const c = cv.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, w, h);
    return { c, w, h, d };
  }
  const dot = (c, x, y, r) => { c.beginPath(); c.arc(x, y, r, 0, 7); c.fill() };
  const noise = (i, t) => Math.abs(Math.sin(i * 1.9 + t) * .6 + Math.sin(i * .73 - t * .6) * .4);

  function label(words, accent) {
    const { c, w, h } = open(el('label')), p = Math.min(h / 7.2, w / DOT.width(words + ' ' + accent));
    const x = DOT.text(c, words + ' ', 0, 0, p, LIT); DOT.text(c, accent, x, 0, p, ORANGE);
  }
  // [[17, 'ч'], [20, 'мин']]
  function count(list) {
    const { c, w, h } = open(el('count')), parts = list.flat().map((s) => String(s).toUpperCase()), gap = parts.length > 2 ? 5 : 6;
    const wide = parts.map((s) => /\d/.test(s) ? DOT.bigWidth(s) : DOT.width(s) * 2), total = wide.reduce((a, b) => a + b + gap, -gap);
    const p = Math.min(w / Math.max(total - 2, 68), h / 27); let x = -2 * p; const y = (h - 27 * p) / 2 - p;
    parts.forEach((s, i) => { /\d/.test(s) ? DOT.big(c, s, x, y, p, LIT) : DOT.text(c, s, x, y + 13 * p, p, LIT, 2); x += (wide[i] + gap) * p });
  }

  // wave: the 72 columns are the whole gap between two bells, n of them are still left; they grow towards the orange line, which is the bell
  let wave = null, timer = 0, tick = 0;
  const heights = () => Array.from({ length: COLUMNS }, (_, i) => i < wave.n ? Math.max(0, Math.round(wave.rows * (.12 + .88 * Math.pow(i / wave.n, 1.6)) * (.25 + .75 * noise(i, tick * .25)))) : i === wave.n && wave.armed ? -1 : 0);
  function column(i, v) {
    const { c, w, h, d, cw } = wave, a = Math.round(i * cw * d) / d, b = Math.round((i + 1) * cw * d) / d;
    c.clearRect(a, 0, b - a, h); c.fillStyle = v < 0 ? ORANGE : i < wave.n ? LIT : OFF;
    const n = v < 0 ? wave.rows : v; for (let j = -n; j <= n; j++) dot(c, (i + .5) * cw, h / 2 + j * cw, cw * (v < 0 ? .38 : .34));
  }
  function step() {
    tick++; const next = heights(); next.forEach((v, i) => { if (v !== wave.now[i]) column(i, v) }); wave.now = next;
  }
  function run() { clearInterval(timer); timer = 0; if (wave && wave.n && !reduced.matches && !document.hidden) timer = setInterval(step, STEP_MS) }
  function setWave(progress) {
    const armed = true, o = open(el('wave')), cw = o.w / COLUMNS;
    wave = { ...o, cw, rows: Math.floor(o.h / 2 / cw - .4), armed, n: Math.min(COLUMNS - 1, Math.max(1, Math.ceil((COLUMNS - 1) * (1 - progress)))) };
    wave.now = heights(); wave.now.forEach((v, i) => column(i, v)); run();
  }
  function stop() { clearInterval(timer); timer = 0; wave = null }

  // ringing: one burst that calms down within 5 s, then a still picture
  const BELL = ['......###......', '....#######....', '...#########...', '..###########..', '..###########..', '..###########..', '..###########..', '.#############.', '.#############.', '...............', '###############', '...............', '.....ooooo.....', '......ooo......'];
  let frame = 0;
  function ring(word, time, art) {
    cancelAnimationFrame(frame); const start = performance.now(); let last = -1e9;
    const draw = (age) => {
      const calm = age >= RING_MS, k = calm ? .28 : Math.max(.28, Math.exp(-age / 2600)), t = calm ? 3 : age / 200;
      const { c, w, h } = open(el('ring')), p = Math.min(h / 7.2, w / (DOT.width(word + ' ' + time) + 2)), mid = 3.5 * p;
      let x = DOT.text(c, word + ' ', 0, 0, p, LIT); if (time) x += DOT.text(c, time, x, 0, p, ORANGE);
      c.fillStyle = LIT; x += 3 * p; if (w - x > 9 * p) for (let i = 0; x < w - p && i < 60; i++, x += p) { const a = Math.round(3 * k * noise(i, t)); for (let j = -a; j <= a; j++) dot(c, x + p / 2, mid + j * p, p * .36) }
      if (art) {
        const { c, w, h } = open(el('art')), q = Math.min(h / 17, w / 46), x0 = w / 2 - 7.5 * q, y0 = h / 2 - 7 * q;
        BELL.forEach((r, j) => [...r].forEach((v, i) => { if (v !== '.') { c.fillStyle = v === 'o' ? ORANGE : LIT; dot(c, x0 + (i + .5) * q, y0 + (j + .5) * q, q * .4) } }));
        c.fillStyle = LIT; for (let i = 0; (i + 10) * q < w / 2; i++) { const a = Math.round(6 * k * (1 - i / 60) * (.2 + .8 * noise(i, t))); for (const s of [-1, 1]) for (let j = -a; j <= a; j++) dot(c, w / 2 + s * (9.5 + i) * q, h / 2 + j * q, q * .3) }
      }
    };
    if (reduced.matches) return draw(RING_MS);
    const loop = (now) => { const age = now - start; if (now - last > 40 || age >= RING_MS) { last = now; draw(age) } if (age < RING_MS) frame = requestAnimationFrame(loop) };
    frame = requestAnimationFrame(loop);
  }
  // The page renders often; a canvas is drawn only when what it shows, or its size, has changed.
  let model = null; const drawn = {};
  const changed = (name, ...key) => { const cv = el(name), k = [...key, cv.clientWidth, cv.clientHeight, devicePixelRatio].join('|'); if (!cv.clientWidth || drawn[name] === k) return false; drawn[name] = k; return true };
  function render() {
    if (!model) return; const { screen: s, body: b } = model;
    if (s.state === 'ringing') {
      stop(); drawn.label = drawn.count = drawn.wave = '';
      const art = ['fallback', 'elsewhere'].includes(b.ringSound);
      if (changed('ring', b.ringKind, s.time, art)) ring(b.ringKind === 'test' ? 'ПРОБА' : 'ЗВЪНИ', b.ringKind === 'test' ? '' : s.time, art);
      return;
    }
    cancelAnimationFrame(frame); drawn.ring = '';
    if (!el('label').clientWidth || !s.parts.length) { drawn.label = drawn.count = drawn.wave = ''; return stop() }
    if (changed('label', s.state, s.time)) label(WORDS[s.state], s.time);
    if (changed('count', JSON.stringify(s.parts))) count(s.parts);
    if (changed('wave', Math.ceil((COLUMNS - 1) * (1 - s.progress)))) setWave(s.progress);
  }
  let wait = 0;
  document.addEventListener('bell:render', (e) => { model = e.detail; render() });
  addEventListener('resize', () => { clearTimeout(wait); wait = setTimeout(render, 80) });
  // Also when one contrast theme replaces another (light to dark)
  const recolour = () => { pickColours(); Object.keys(drawn).forEach((name) => { drawn[name] = '' }); render() };
  contrast.addEventListener('change', recolour); matchMedia('(prefers-color-scheme:dark)').addEventListener('change', recolour);
  document.addEventListener('visibilitychange', run); reduced.addEventListener('change', run);
})();
