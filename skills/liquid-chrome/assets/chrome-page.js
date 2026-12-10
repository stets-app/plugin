// The page around a liquid-chrome word: the word you can touch. The chrome pours in, then the letters answer the pointer or a
// finger: rings spread where you move over them, a soft dent follows a mouse, and a press pulls a drop out of
// any letter (or the period itself) that springs back when you let go. With reduced motion only what follows your
// own hand stays: the dent and the pull (it goes straight back, no spring, no rings, no tilt).
// The camera button ([data-camera]) puts you in the reflection: the picture goes from the camera to the GPU and
// nowhere else (never read back, never sent). It stops when pressed again, when the tab is hidden or left.
// The word field ([data-word]) puts your own word in chrome (on this page only; it goes nowhere).
// ?t=<seconds> freezes a moment (for stills); ?demo=drop|dot|rings|press shows one touch frozen (needs ?t=);
// ?sweep=<0..1> holds the glare at that place across the word.
import { graphemes, liquidChrome } from './liquid-chrome.js';

// one camera for every chrome on the page
const cam = { on: false, video: null, stream: null };
const chromes = new Set();   // {lc, kick}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);

export async function startChrome() {
  const q = new URLSearchParams(location.search);
  const frozen = q.has('t') ? parseFloat(q.get('t')) || 0 : null;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  try { await Promise.all([document.fonts.load('650 100px "Inter Tight"'), document.fonts.load('600 40px "Inter Tight"')]); } catch {}
  await document.fonts.ready;

  const reveals = [...document.querySelectorAll('[data-reveal]')];
  const light = document.querySelector('[data-chrome="light"]');
  const sweepAt = q.has('sweep') ? parseFloat(q.get('sweep')) : null;
  const ok = light && touchable(light, { intro: true, frozen, still, demo: q.get('demo'), reveals, sweepAt });
  if (!ok) {                                   // no WebGL: the CSS chrome stays, and nothing to touch
    document.documentElement.classList.add('no-lc');
    reveals.forEach((el) => el.classList.add('on'));
    return;
  }
  const dark = document.querySelector('[data-chrome="dark"]');
  if (dark) {                                  // made when it comes near: a raster costs ~0.2 s
    new IntersectionObserver(([e], io) => {
      if (e.isIntersecting) { io.disconnect(); touchable(dark, { dark: true, frozen, still, demo: q.get('demo'), sweepAt }); }
    }, { rootMargin: '800px 0px' }).observe(dark);
  }
  return { camera: cameraControls(), word: wordControls([light, dark].filter(Boolean)) };
}

// Your own word: typed into the field, it replaces the word in both chromes (the period stays: it's the drop and
// the mirror ball). Only on this page, for this visit: nothing is sent or kept.
const MAX_WORD = 14;
function wordControls(els) {
  const box = document.querySelector('[data-word-box]');
  const input = document.querySelector('[data-word]');
  if (!box || !input) return () => {};
  let timer = 0;
  const apply = () => {
    const clean = input.value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
    const w = graphemes(clean).slice(0, MAX_WORD).map((x) => x.segment).join('').trim() || 'Gleam';   // 14 characters as seen
    for (const el of els) setWord(el, `${w}.`);
    for (const c of chromes) c.retext();
  };
  input.maxLength = MAX_WORD * 4;   // room for emoji (several UTF-16 units each); apply() keeps 14 characters
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(apply, 250); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); apply(); input.blur(); } });
  // a turned phone or a narrower window: fit the word again (the chrome redraws itself when its size changes)
  let refit = 0;
  addEventListener('resize', () => { clearTimeout(refit); refit = setTimeout(() => els.forEach(fit), 200); });
  box.hidden = false;
  return (w) => { input.value = w; apply(); };
}

// the word's own text node (the canvas sits next to it), then a font size that fits the section, never larger than the CSS one
function setWord(el, text) {
  const node = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
  if (!node || node.data === text) return;
  node.data = text;
  fit(el);
}
function fit(el) {
  el.style.fontSize = '';
  const room = el.closest('section').clientWidth - 40, w = el.getBoundingClientRect().width;
  if (w > room) el.style.fontSize = `${Math.floor(parseFloat(getComputedStyle(el).fontSize) * room / w)}px`;
}

// The camera button: shown only where a camera may be asked for (a secure page that the site's headers allow it on)
function cameraControls() {
  const box = document.querySelector('[data-camera-box]');
  const btn = document.querySelector('[data-camera]');
  const note = document.querySelector('[data-camera-note]');
  const label = btn && btn.querySelector('[data-camera-label]');
  const allowed = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext &&
    !(document.featurePolicy && !document.featurePolicy.allowsFeature('camera'));
  if (!btn || !allowed) return async () => false;
  const idle = note ? note.textContent : '';
  const show = (on, msg) => {
    btn.setAttribute('aria-pressed', String(on));
    if (label) label.textContent = on ? 'Turn off the camera' : 'Turn on the camera';
    if (note) note.textContent = msg ?? (on ? 'Live, in your browser only: nothing is recorded or sent.' : idle);
  };
  async function start() {
    if (cam.on) return true;
    btn.disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.srcObject = stream;
      await v.play();
      Object.assign(cam, { on: true, video: v, stream });
      stream.getVideoTracks().forEach((t) => t.addEventListener('ended', () => stop()));
      for (const c of chromes) { c.lc.setCamera(v); c.glare(); }
      show(true);
      return true;
    } catch (e) {
      const n = e && e.name;
      show(false, n === 'NotAllowedError' || n === 'SecurityError' ? "The camera wasn't allowed, so the chrome reflects the room."
        : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'No camera found.' : "The camera didn't start.");
      return false;
    } finally { btn.disabled = false; }
  }
  function stop() {
    if (!cam.on) return;
    cam.on = false;
    if (cam.stream) cam.stream.getTracks().forEach((t) => t.stop());   // the camera's light goes out
    cam.stream = null;
    for (const c of chromes) c.kick();                                   // the picture fades, then lets go
    show(false);
  }
  btn.addEventListener('click', () => (cam.on ? stop() : start()));
  addEventListener('pagehide', stop);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  box.hidden = false;
  return (on) => (on ? start() : (stop(), Promise.resolve(false)));
}

function touchable(el, { dark = false, intro = false, frozen = null, still = false, demo = null, reveals = [], sweepAt = null } = {}) {
  const lc = liquidChrome(el, { dark, room: true });
  if (!lc) return null;
  const s = lc.state;
  const area = el.closest('section') || el;
  const t0 = performance.now();
  // reduced motion: time stands still at the settled moment, so a frame drawn for input never jumps the drift
  const now = () => (frozen != null ? frozen : still ? 4 : (performance.now() - t0) / 1000);
  const moving = frozen == null && !still;
  const POUR = intro && !still ? [0.25, 1.6] : null;            // the chrome pours in: start, end (s)

  let visible = true, raf = 0, lastTouch = -1e9, lastIdle = 0;
  let drag = null;       // {id, kind: 'drop' | 'dot', ax, ay, px, py, t0}
  let spring = null;     // after a release: {kind, ax, ay, fx, fy, r, t0, rang}
  let hover = null;      // a mouse over the letters: {x, y}
  let lastP = null, lastT = 0, travel = 0;
  let sweepStart = 2.2;   // the glare crosses the word every 7 s from here; glare() sends one now
  const tilt = [0, 0];
  const camLive = () => cam.on || s.cam > 0.001;

  const local = (e) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  // rings spread on their own, so with reduced motion there are none (a frozen still may show them)
  const ring = (x, y, a, t = now()) => { if (still && frozen == null) return; s.rings.push({ x, y, t0: t, a }); if (s.rings.length > 6) s.rings.shift(); };
  const dropR = () => lc.fs * 0.1;
  // a pull meets more resistance the further it goes, and stays on the canvas
  function pulled(ax, ay, px, py, maxL, r) {
    const dx = px - ax, dy = py - ay, L = Math.hypot(dx, dy) || 1e-6;
    const k = (maxL * Math.tanh(L / maxL)) / L, b = lc.bounds, m = r * 1.3;
    return { x: clamp(ax + dx * k, b.x0 + m, b.x1 - m), y: clamp(ay + dy * k, b.y0 + m, b.y1 - m) };
  }

  el.addEventListener('pointerdown', (e) => {
    if (drag || (POUR && now() < POUR[1])) return;
    const p = local(e), dot = lc.dot;
    const kind = dot && Math.hypot(p.x - dot.x, p.y - dot.y) < dot.r * 1.8 ? 'dot' : lc.hit(p.x, p.y) ? 'drop' : null;
    if (!kind) return;
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch {}
    spring = null; s.dropAt = null; s.grab = null;
    drag = { id: e.pointerId, kind, ax: kind === 'dot' ? dot.x : p.x, ay: kind === 'dot' ? dot.y : p.y, px: p.x, py: p.y, t0: now() };
    el.classList.add('grabbing');
    if (kind === 'drop') ring(p.x, p.y, 0.12);
    lastTouch = now(); kick();
  });
  area.addEventListener('pointermove', (e) => {
    const p = local(e), r = el.getBoundingClientRect();
    if (!still) { tilt[0] = clamp((p.x / r.width) * 2 - 1, -1, 1); tilt[1] = clamp((p.y / r.height) * 2 - 1, -1, 1); }
    if (drag && e.pointerId === drag.id) { drag.px = p.x; drag.py = p.y; lastTouch = now(); kick(); return; }
    if (e.pointerType === 'mouse' && lc.hit(p.x, p.y)) {
      hover = p;
      const t = now();
      if (lastP) {
        const d = Math.hypot(p.x - lastP.x, p.y - lastP.y);
        travel += d;
        if (travel > lc.fs * 0.07) { ring(p.x, p.y, clamp(d / Math.max(t - lastT, 1 / 120) / (lc.fs * 9), 0.04, 0.15)); travel = 0; }
      }
      lastP = p; lastT = t; lastTouch = t;
    } else { hover = null; lastP = null; }
    kick();
  });
  area.addEventListener('pointerleave', () => { hover = null; lastP = null; tilt[0] = tilt[1] = 0; kick(); });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const cur = drag.kind === 'dot' ? s.dropAt : s.grab;
    spring = moving ? { kind: drag.kind, ax: drag.ax, ay: drag.ay, fx: cur ? cur.x : drag.ax, fy: cur ? cur.y : drag.ay, r: dropR(), t0: now() } : null;
    if (!moving) { s.dropAt = null; s.grab = null; }
    try { el.releasePointerCapture(e.pointerId); } catch {}
    drag = null; el.classList.remove('grabbing'); lastTouch = now(); kick();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);

  // one touch, frozen, for stills
  if (demo && frozen != null) {
    const b = lc.box, fs = lc.fs, dot = lc.dot;
    const on = (fx, fy) => { for (let i = 0; i < 40; i++) { const x = b.x0 + (b.x1 - b.x0) * (fx + (i % 7) * 0.01), y = b.top + (b.base - b.top) * (fy + Math.floor(i / 7) * 0.04); if (lc.hit(x, y)) return { x, y }; } return null; };
    const m = on(0.8, 0.3);   // the top of the m: above it is empty canvas
    if (demo === 'drop' && m) drag = { id: -1, kind: 'drop', ax: m.x, ay: m.y, px: m.x + fs * 0.3, py: m.y - fs * 0.5, t0: frozen - 1 };
    if (demo === 'dot' && dot) drag = { id: -1, kind: 'dot', ax: dot.x, ay: dot.y, px: dot.x + fs * 0.7, py: dot.y + fs * 0.2, t0: frozen - 1 };
    if (demo === 'rings') { const a = on(0.45, 0.3), c = on(0.75, 0.55); if (a) ring(a.x, a.y, 0.13, frozen - 0.45); if (c) ring(c.x, c.y, 0.11, frozen - 0.25); }
    if (demo === 'press') { const a = on(0.82, 0.25); if (a) { hover = a; s.press = { x: a.x, y: a.y, r: fs * 0.1, depth: 0.3 }; } }
  }

  function frame() {
    const t = now();
    s.time = t;
    // the pour, from the G
    if (POUR) {
      const b = lc.box;
      s.pour = t < POUR[1] ? { x: b.x0 + (b.x1 - b.x0) * 0.1, y: (b.top + b.base) / 2, r: ease((t - POUR[0]) / (POUR[1] - POUR[0])) * (b.x1 - b.x0) * 1.2 } : null;
    }
    for (const r of reveals) r.classList.toggle('on', still || t >= parseFloat(r.dataset.reveal));
    // the glare, now and then, and the reflections lean toward the pointer
    if (t - sweepStart > 7) sweepStart += 7 * Math.floor((t - sweepStart) / 7);
    const ph = t - sweepStart;
    s.sweep = sweepAt != null ? sweepAt : moving && ph >= 0 && ph < 1.6 ? -0.3 + 1.6 * (ph / 1.6) : -1;
    s.mouse[0] += (tilt[0] - s.mouse[0]) * (moving ? 0.06 : 1); s.mouse[1] += (tilt[1] - s.mouse[1]) * (moving ? 0.06 : 1);
    // the dent follows a mouse over the letters
    if (hover && !drag) {
      if (!s.press) s.press = { x: hover.x, y: hover.y, r: lc.fs * 0.1, depth: 0 };
      s.press.x += (hover.x - s.press.x) * 0.35; s.press.y += (hover.y - s.press.y) * 0.35;
    }
    if (s.press) {
      s.press.depth += ((hover && !drag ? 0.3 : 0) - s.press.depth) * (moving ? 0.12 : 1);
      if (!hover && s.press.depth < 0.003) s.press = null;
    }
    // a drop being pulled, or springing back
    if (drag) {
      const isDot = drag.kind === 'dot';
      const r = isDot ? lc.dot.r : dropR() * (still ? 1 : 0.45 + 0.55 * ease((t - drag.t0) / 0.15));
      const p = pulled(drag.ax, drag.ay, drag.px, drag.py, lc.fs * (isDot ? 0.9 : 0.42), r);
      if (isDot) s.dropAt = p; else s.grab = { ax: drag.ax, ay: drag.ay, x: p.x, y: p.y, r };
    } else if (spring) {
      const q = t - spring.t0, k = Math.exp(-5.5 * q) * Math.cos(15 * q);
      const x = spring.ax + (spring.fx - spring.ax) * k, y = spring.ay + (spring.fy - spring.ay) * k;
      if (spring.kind === 'dot') s.dropAt = { x, y };
      else s.grab = { ax: spring.ax, ay: spring.ay, x, y, r: spring.r * (1 - ease((q - 0.45) / 0.6)) };
      if (!spring.rang && q > 0.1) { spring.rang = true; ring(spring.ax, spring.ay, 0.12); }
      if (q > 1.1) { spring = null; s.dropAt = null; s.grab = null; }
    }
    // left alone for a while: now and then a ring, to show it's liquid
    if (moving && t > 3.5 && t - lastTouch > 5 && t - lastIdle > 3.2) {
      lastIdle = t;
      const b = lc.box;
      for (let i = 0; i < 24; i++) {
        const x = b.x0 + Math.random() * (b.x1 - b.x0), y = b.top + Math.random() * (b.base - b.top);
        if (lc.hit(x, y)) { ring(x, y, 0.07); break; }
      }
    }
    s.rings = s.rings.filter((r) => t - r.t0 < 2.4);
    // the camera fades in and out (at once with reduced motion); once gone, the chrome lets go of the video
    s.cam += ((cam.on ? 1 : 0) - s.cam) * (moving ? 0.08 : 1);
    if (!cam.on && s.cam < 0.001) { s.cam = 0; if (lc.camera) lc.setCamera(null); }
    // the period swells into a mirror ball while the camera is on
    s.dotScale = 1 + 1.1 * s.cam;
    lc.draw();
  }
  // a live camera keeps drawing, with reduced motion too: the picture is what was asked for (the chrome stays still)
  function loop() { frame(); raf = visible && (moving || camLive()) ? requestAnimationFrame(loop) : 0; }
  // input always draws, also when nothing loops (reduced motion, a frozen still, off-screen)
  function kick() { if (!raf) { if (visible && (moving || camLive())) loop(); else frame(); } }
  const glare = () => { sweepStart = now() + 0.15; kick(); };
  // a new word: drop whatever the hand was doing, draw the letters again, and send the glare over them
  function retext() {
    if (drag) { try { el.releasePointerCapture(drag.id); } catch {} el.classList.remove('grabbing'); }
    drag = null; spring = null; hover = null; lastP = null;
    Object.assign(s, { grab: null, dropAt: null, press: null, rings: [] });
    lc.raster();
    glare();
  }
  chromes.add({ lc, kick, retext, glare });
  if (cam.on) lc.setCamera(cam.video);

  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) kick(); }).observe(area);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
  loop();
  return lc;
}
