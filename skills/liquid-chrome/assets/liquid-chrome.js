// Liquid chrome: turns a text element into inflated, mercury-like letters drawn with WebGL2.
// The element keeps its real text (for search engines, screen readers and layout); the canvas sits on top.
// Pipeline: the text is rasterised (slightly fattened) into a mask, an inside-distance field gives each
// stroke a round, inflated height, and a fragment shader shades that height as chrome: a mirror-silver
// top, a wavy dark "liquid line", a warm lower half, dark rims, highlights and a soft shadow.
// The period is drawn as a separate drop, so it can be pulled out and snap back. setCamera(video) puts a camera's
// picture in the reflection (mirrored, wrapped round the letters); the picture never leaves the GPU.

const VERT = `#version 300 es
in vec2 a;
out vec2 v_uv;
void main(){ v_uv = vec2(a.x*0.5+0.5, 0.5-a.y*0.5); gl_Position = vec4(a,0.,1.); }`;

const FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;   // r: inside distance / R (a: its rounding remainder x1024), g: blurred letters, b: shadow
uniform vec2 u_tsize;      // texture size, px
uniform float u_R;         // inflate radius, texture px
uniform float u_time;
uniform vec2 u_mouse;      // -1..1
uniform vec3 u_pour;       // centre (texture px), radius; radius < 0: everything shown
uniform vec4 u_drop;       // rest centre, current centre (texture px)
uniform float u_dropR;     // the period's radius, texture px; 0: no period
uniform float u_sweep;     // light sweep position across the word (0..1), off outside -0.3..1.3
uniform vec4 u_box;        // the letters' box: x0, y0 (cap top), x1, y1 (baseline), texture px
uniform float u_dark;      // 1 on a dark ground
uniform float u_ripple;    // extra wave on the surface (after a pull)
uniform vec4 u_grab;       // a drop pulled out of a letter: anchor, pointer (texture px)
uniform float u_grabR;     // its radius, texture px; 0: none
uniform vec4 u_press;      // a soft dent under the pointer: x, y, radius (texture px), depth
uniform vec4 u_rip[6];     // rings spreading over the letters: x, y (texture px), start time, strength
uniform int u_nrip;
uniform vec2 u_ripk;       // their wavelength (texture px) and speed (texture px a second)
uniform sampler2D u_cam;   // the camera's picture, as the camera sees it (not mirrored); unit 1
uniform float u_camOn;     // 0..1: how much of the reflection is the camera
uniform vec2 u_camK;       // how much of the picture the word spans: x, and y
uniform vec4 u_camB;       // how much a stroke's curve bends it (x, y), the picture's centre height, contrast

float prof(float x){ x = clamp(x, 0., 1.); return sqrt(max(0., x*(2.-x))); }
float smin(float a, float b, float k){ float h = clamp(0.5+0.5*(b-a)/k, 0., 1.); return mix(b, a, h) - k*h*(1.-h); }
float sdSeg(vec2 p, vec2 a, vec2 b, float ra, float rb){
  vec2 pa = p-a, ba = b-a;
  float h = clamp(dot(pa, ba)/max(dot(ba, ba), 1e-4), 0., 1.);
  return length(pa-ba*h) - mix(ra, rb, h);
}
float dropAB(vec2 p, vec2 a, vec2 b, float rr){
  float L = length(b-a);
  float s = clamp(L/(rr*5.), 0., 1.);
  float r0 = rr*(1.-0.22*s);            // what stays behind
  float r1 = rr*(1.-0.38*s);            // the drop being pulled
  if (s < 0.001) return length(p-a) - r0;
  // one liquid from the first frame: the two ends melt together, no crease between them
  float d = smin(length(p-a) - r0, length(p-b) - r1, rr*0.6*min(1., s*4.));
  // a liquid bridge: wide at both ends, pinched in the middle as it stretches
  vec2 m = mix(a, b, 0.55);
  float thin = rr*mix(0.55, 0.1, s);
  float k = rr*0.55*s;
  d = smin(d, sdSeg(p, a, m, r0*0.75, thin), k);
  d = smin(d, sdSeg(p, m, b, thin, r1*0.75), k);
  return d;
}
float dropSDF(vec2 p){ return u_dropR <= 0. ? 1e5 : dropAB(p, u_drop.xy, u_drop.zw, u_dropR); }
float grabSDF(vec2 p){ return u_grabR <= 0. ? 1e5 : dropAB(p, u_grab.xy, u_grab.zw, u_grabR); }
float pourEdge(vec2 p){
  if (u_pour.z < 0.) return 1e5;
  vec2 q = p - u_pour.xy;
  float ang = atan(q.y, q.x);
  float n = sin(ang*5.+u_time*2.)*0.06 + sin(ang*11.-u_time*3.)*0.03;
  return length(q)*(1.+n) - u_pour.z;   // < 0 inside the poured area
}
float H(vec2 p){
  vec4 t = texture(u_tex, p/u_tsize);
  float h = prof(t.r + t.a/1024.);
  // touch: rings spreading from the pointer and a dent under it, on the letters only
  if (u_nrip > 0 || u_press.w > 0.) {
    float m = 0.;
    for (int i = 0; i < 6; i++) {
      if (i >= u_nrip) break;
      vec4 q = u_rip[i];
      float age = max(u_time - q.z, 0.);
      float x = length(p - q.xy) - age*u_ripk.y;
      m += q.w*exp(-age*2.2)*sin(x*6.2832/u_ripk.x)*exp(-x*x/(u_ripk.x*u_ripk.x*1.4));
    }
    vec2 dp = p - u_press.xy;
    m -= u_press.w*exp(-dot(dp, dp)/(u_press.z*u_press.z));
    h += m*smoothstep(0., 0.3, h);
  }
  // the period is round all the way in (a sphere of its own radius, also when it swells into a mirror ball)
  float dr = max(u_dropR, u_R);
  h = max(h, dr/u_R*prof(-dropSDF(p)/dr));
  h = max(h, prof(-grabSDF(p)/u_R));
  float e = pourEdge(p);
  if (e < 1e4) h += 0.28*exp(-pow(e/(u_R*0.9), 2.))*step(0.001, h);
  return h;
}

void main(){
  vec2 p = v_uv*u_tsize;
  vec4 tx = texture(u_tex, v_uv);
  float dS = dropSDF(p);
  // the edge sits where the blurred letters cross one half: distance to it = (g - 0.5) / |grad g|
  float gx = texture(u_tex, (p+vec2(1.,0.))/u_tsize).g - texture(u_tex, (p-vec2(1.,0.))/u_tsize).g;
  float gy = texture(u_tex, (p+vec2(0.,1.))/u_tsize).g - texture(u_tex, (p-vec2(0.,1.))/u_tsize).g;
  float edge = (tx.g - 0.5)/max(0.5*length(vec2(gx, gy)), 1e-4);
  float a = max(clamp(edge*0.8 + 0.5, 0., 1.), smoothstep(0.8, -0.8, min(dS, grabSDF(p))));

  // shadow: the letters' blurred mask, a little lower
  vec2 so = vec2(0., u_R*0.55);
  float sh = texture(u_tex, (p-so)/u_tsize).b;
  sh = max(sh, smoothstep(u_dropR*1.6, -u_dropR*0.6, dropSDF(p-so)));
  if (u_grabR > 0.) sh = max(sh, smoothstep(u_grabR*1.6, -u_grabR*0.6, grabSDF(p-so)));

  float reveal = 1.;
  float e = pourEdge(p);
  if (e < 1e4) reveal = u_pour.z <= 0.5 ? 0. : smoothstep(u_R*0.25, -u_R*0.25, e);
  a *= reveal; sh *= reveal;

  if (a < 0.002 && sh < 0.002) { o = vec4(0.); return; }

  // normal from the height field
  float k = u_R*0.9;
  // over 1.5 texels each way: a 1-texel step picks up the texture's linear interpolation as a faint hatch
  const float st = 1.5;
  float hx = H(p+vec2(st,0.)) - H(p-vec2(st,0.));
  float hy = H(p+vec2(0.,st)) - H(p-vec2(0.,st));
  float h0 = H(p);
  vec3 N = normalize(vec3(-hx*k/(2.*st), hy*k/(2.*st), 1.));
  // the surface keeps moving, most on the flat tops
  float flat_ = smoothstep(0.35, 0.95, h0);
  float tt = u_time;
  vec2 w = vec2(sin(p.x*0.018+tt*0.9+sin(p.y*0.031-tt*0.55)), cos(p.y*0.024-tt*0.7+sin(p.x*0.015+tt*0.45)));
  w += u_ripple*vec2(sin(p.x*0.06-tt*9.), cos(p.y*0.05-tt*8.));
  N = normalize(N + vec3(w*0.07*flat_, 0.));

  vec3 r = reflect(vec3(0., 0., -1.), N);
  float xn = (p.x-u_box.x)/(u_box.z-u_box.x);
  float yn = (p.y-u_box.y)/(u_box.w-u_box.y);

  // What the mirror sees: a bright studio above a dark horizon line, a warm floor below it (the page's own paper).
  // t < 0 is above the horizon, t > 0 below; the surface's tilt moves the line, so it bends round every stroke.
  float wave = 0.026*sin(xn*7.+tt*0.8) + 0.012*sin(xn*19.-tt*1.3) + 0.006*sin(xn*41.+tt*2.1);
  float t = yn - 0.45 + wave - r.y*(opts_TILT) + u_mouse.y*0.03;
  float rx = r.x + u_mouse.x*0.1 + 0.05*sin(tt*0.27);

  // the studio: white, a soft grey band with a hint of blue, white again, darker far up
  vec3 sky = vec3(0.972, 0.976, 0.988);
  sky = mix(sky, vec3(0.74, 0.76, 0.80), smoothstep(0.16, 0.34, -t)*(1.-smoothstep(0.5, 0.78, -t))*0.85);
  sky = mix(sky, vec3(0.50, 0.52, 0.57), smoothstep(0.95, 1.5, -t));
  sky *= 0.9 + 0.1*(0.5+0.5*sin(rx*7.+1.2));                        // upright light strips
  // the floor: bright just under the line, warm paper, darker further off
  vec3 floor_ = mix(vec3(0.95, 0.935, 0.90), vec3(0.83, 0.79, 0.73), smoothstep(0.03, 0.32, t));
  floor_ = mix(floor_, vec3(0.62, 0.58, 0.52), smoothstep(0.55, 1.15, t));
  floor_ *= 0.95 + 0.05*sin(rx*5.0+0.4);
  // where the surface curves hard, t changes faster than a pixel: widen the line by the pixel's footprint and
  // fade it as much, so it never breaks into speckle
  float fw = fwidth(t);
  vec3 col = mix(sky, floor_, smoothstep(-0.004-fw, 0.004+fw, t));
  // the horizon: one thin dark line
  float lw = max(opts_LINE, fw*1.3);
  col = mix(col, vec3(0.05, 0.05, 0.065), exp(-pow(t/lw, 2.))*0.96*min(1., opts_LINE/lw*1.4));
  // the camera: you, in the chrome. A mirror shows you mirrored: looking right it sees your right, which is the
  // camera picture's left. The word acts as one big curved mirror (where you are on it picks the part of the
  // picture) and each stroke's curve bends it, so the picture wraps round the letters.
  if (u_camOn > 0.001) {
    // the letters: each stroke reflects the whole picture, squeezed, like a spoon (where it sits shifts it a little);
    // the period: a mirror ball, its middle on you (a face sits a little above the picture's middle)
    float ball = smoothstep(0.5, -1.5, dS);
    vec2 bend = mix(u_camB.xy, vec2(0.17, 0.2), ball);
    vec2 cu = vec2(0.5 - ((xn-0.5)*u_camK.x*(1.-ball) + r.x*bend.x + u_mouse.x*0.03),
                   mix(u_camB.z, 0.37, ball) + (yn-0.5)*u_camK.y*(1.-ball) - r.y*bend.y + wave*0.3*(1.-ball));
    vec3 cam = texture(u_cam, clamp(cu, vec2(0.002), vec2(0.998)), mix(opts_CAMBLUR, 0.6, ball)).rgb;
    cam = clamp((cam - 0.5)*u_camB.w + 0.5, 0., 1.);
    float l = dot(cam, vec3(0.299, 0.587, 0.114));
    cam = mix(vec3(l), cam, 0.82)*0.86 + 0.07;   // metal greys colours a little, and is never fully black or white
    col = mix(col, cam, u_camOn*0.9);
    // a trace of the horizon stays: it's still chrome
    col = mix(col, vec3(0.05, 0.05, 0.065), exp(-pow(t/lw, 2.))*0.35*u_camOn*(1.-ball)*min(1., opts_LINE/lw*1.4));
  }
  // the walls left and right
  col = mix(col, vec3(0.34, 0.35, 0.38), smoothstep(0.72, 1.0, abs(rx))*0.65);
  // where the surface turns away the mirror looks behind the letter: a thin dark rim
  col = mix(col, vec3(0.36, 0.365, 0.38), smoothstep(opts_RIM0, -0.92, r.z));
  // highlights
  vec3 L1 = normalize(vec3(-0.45, 0.62, 0.65));
  vec3 L2 = normalize(vec3(0.55, 0.35, 0.76));
  col += vec3(1.)*pow(max(dot(r, L1), 0.), 70.)*0.85;
  col += vec3(1.)*pow(max(dot(r, L2), 0.), 140.)*0.5;
  // the glare: a slanted band of light that slides over the word. It moves with the reflection, so it bends round
  // every stroke and jumps across the rims (a flat stripe would look painted on); a sharp core, a soft halo, and a
  // faint prism where it fades (red trailing, blue leading). Dimmer over the camera, so it never hides you.
  if (u_sweep > -0.3 && u_sweep < 1.3) {
    float gx = xn + (yn-0.5)*0.36 + r.x*opts_GBEND - r.y*0.03 - u_sweep;
    float face = 0.45 + 0.55*smoothstep(-0.2, 0.9, N.z);
    const float gw = opts_GWIDTH, gp = gw*0.55;
    vec3 band = vec3(exp(-pow((gx+gp)/gw, 2.)), exp(-pow(gx/gw, 2.)), exp(-pow((gx-gp)/gw, 2.)))*0.8
              + vec3(exp(-pow(gx/(gw*4.), 2.)))*0.26;
    col += band*face*(1. - 0.45*u_camOn);
  }
  // on a dark ground: deeper bands, brighter highlights
  col = mix(col, col*col*1.12+0.02, u_dark*0.45);
  col = clamp(col, 0., 1.);

  float shA = sh*(1.-a)*mix(0.20, 0., u_dark);
  o = vec4(col*a, a+shA);
}`;

// a text's characters as the reader sees them, each with its offset (Intl.Segmenter; else by code point)
export function graphemes(text) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)];
  const out = []; let i = 0;
  for (const c of text) { out.push({ segment: c, index: i }); i += c.length; }
  return out;
}

// round to the nearest half-float (10-bit mantissa), for values 0..1
function f16(x) { if (x <= 0) return 0; const s = Math.pow(2, Math.floor(Math.log2(x)) - 10); return Math.round(x / s) * s; }

function edt(grid, w, h) {
  // Felzenszwalb & Huttenlocher squared distance transform, in place on a Float32Array
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (len, get, set) => {
    for (let q = 0; q < len; q++) f[q] = get(q);
    let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s;
      do { const r = v[k]; s = ((f[q] + q * q) - (f[r] + r * r)) / (2 * q - 2 * r); if (s <= z[k]) k--; else break; } while (k >= 0);
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; const r = v[k]; d[q] = (q - r) * (q - r) + f[r]; }
    for (let q = 0; q < len; q++) set(q, d[q]);
  };
  for (let x = 0; x < w; x++) pass(h, (y) => grid[y * w + x], (y, val) => { grid[y * w + x] = val; });
  for (let y = 0; y < h; y++) pass(w, (x) => grid[y * w + x], (x, val) => { grid[y * w + x] = val; });
}

function boxBlur(src, w, h, r, passes) {
  if (r < 1) return src;
  let a = src, b = new Float32Array(src.length);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {           // horizontal
      const row = y * w; let acc = 0; const n = 2 * r + 1;
      for (let x = -r; x <= r; x++) acc += a[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        b[row + x] = acc / n;
        acc += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {           // vertical
      let acc = 0; const n = 2 * r + 1;
      for (let y = -r; y <= r; y++) acc += b[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = acc / n;
        acc += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
      }
    }
  }
  return a;
}

export function liquidChrome(el, opts = {}) {
  const dark = opts.dark ? 1 : 0;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.className = 'lc-canvas';
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false, alpha: true });
  if (!gl) { el.classList.add('lc-fallback'); return null; }
  el.classList.add('lc-on');
  el.style.position = el.style.position || 'relative';
  el.appendChild(canvas);

  const prog = gl.createProgram();
  // a few looks can be tuned per element: the line's tilt with the surface, its width, where the dark rim starts
  const f = (x) => (Number.isInteger(x) ? x + '.' : String(x));
  const frag = FRAG.replace('opts_TILT', f(opts.tilt ?? 0.9)).replaceAll('opts_LINE', f(opts.line ?? 0.034)).replace('opts_RIM0', f(opts.rim ?? -0.35)).replace('opts_CAMBLUR', f((opts.cam && opts.cam.blur) ?? 1.8)).replace('opts_GBEND', f(opts.glareBend ?? 0.08)).replace('opts_GWIDTH', f(opts.glareWidth ?? 0.02));
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]]) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.error(gl.getShaderInfoLog(s)); el.classList.add('lc-fallback'); canvas.remove(); return null; }
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog); gl.useProgram(prog);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  for (const n of ['u_tex', 'u_tsize', 'u_R', 'u_time', 'u_mouse', 'u_pour', 'u_drop', 'u_dropR', 'u_sweep', 'u_box', 'u_dark', 'u_ripple', 'u_grab', 'u_grabR', 'u_press', 'u_rip', 'u_nrip', 'u_ripk', 'u_cam', 'u_camOn', 'u_camK', 'u_camB']) U[n] = gl.getUniformLocation(prog, n);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(U.u_cam, 1);
  // the camera (setCamera): a video element; its frames go to texture unit 1, the letters stay on unit 0
  let cam = null, camTex = null, camT = -1, camW = 4, camH = 3;

  // geometry, all in CSS px relative to the element's box, and the texture scale
  const g = { scale: 1, pad: [0, 0, 0, 0], fs: 0, R: 0, box: [0, 0, 0, 0], dot: null, tw: 0, th: 0, W: 0, H: 0 };
  // grab: {ax, ay, x, y, r}, press: {x, y, r, depth}, rings: [{x, y, t0, a}], all in CSS px relative to the element
  const state = { time: 0, mouse: [0, 0], pour: null, dropAt: null, sweep: -1, ripple: 0, grab: null, press: null, rings: [], cam: 0 };
  const ripBuf = new Float32Array(24);

  function raster() {
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    if (!rect.width) return false;
    size = Math.round(rect.width) + 'x' + Math.round(rect.height);
    const fs = parseFloat(cs.fontSize);
    const padL = fs * (opts.room ? 0.4 : 0.3), padT = fs * (opts.room ? 0.35 : 0.25), padR = fs * (opts.room ? 0.8 : 0.6), padB = fs * (opts.room ? 0.6 : 0.45);
    const W = rect.width + padL + padR, Hh = rect.height + padT + padB;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let scale = Math.min(dpr, 1.5);
    if (W * scale > 2600) scale = 2600 / W;
    const tw = Math.max(2, Math.round(W * scale)), th = Math.max(2, Math.round(Hh * scale));
    const c2 = document.createElement('canvas'); c2.width = tw; c2.height = th;
    const ctx = c2.getContext('2d');
    ctx.font = `${cs.fontWeight} ${fs * scale}px ${cs.fontFamily}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#fff';
    ctx.lineJoin = 'round'; ctx.lineWidth = fs * scale * (opts.fat ?? 0.02);
    const node = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    const text = node.textContent;
    const range = document.createRange();
    let capTop = Infinity, base = 0, x0 = Infinity, x1 = 0, dot = null;
    // a drawn shape in place of the text (opts.shape(ctx, x, y, w, h): the element's box in texture px; fill it white,
    // return [x0, top, x1, bottom]): a logo, an icon. The text stays in the DOM for layout and readers.
    if (opts.shape) [x0, capTop, x1, base] = opts.shape(ctx, padL * scale, padT * scale, rect.width * scale, rect.height * scale);
    // whole characters (an emoji or an accent is more than one UTF-16 unit; drawn in halves it breaks)
    else for (const { segment: ch, index: i } of graphemes(text)) {
      if (!ch.trim()) continue;
      range.setStart(node, i); range.setEnd(node, i + ch.length);
      const r = range.getClientRects()[0]; if (!r) continue;
      const m = ctx.measureText(ch);
      const asc = m.fontBoundingBoxAscent ?? fs * scale * 0.93;
      const x = (r.left - rect.left + padL) * scale;
      const y = (r.top - rect.top + padT) * scale + asc;
      base = y;
      if (ch === '.' && i + 1 === text.length && opts.drop !== false) {
        const cx = x + (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2;
        const cy = y - (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
        const rad = (m.actualBoundingBoxRight + m.actualBoundingBoxLeft) / 2 + ctx.lineWidth / 2;
        dot = { x: cx, y: cy, r: rad };
        continue;
      }
      ctx.strokeText(ch, x, y); ctx.fillText(ch, x, y);
      capTop = Math.min(capTop, y - m.actualBoundingBoxAscent);
      x0 = Math.min(x0, x - m.actualBoundingBoxLeft); x1 = Math.max(x1, x + m.actualBoundingBoxRight);
    }
    // only a period (no letters): the room's reflection still needs a box to map onto, word-sized round the drop
    if (!isFinite(capTop) && dot) { capTop = dot.y - fs * scale * 0.7; base = dot.y + dot.r; x0 = dot.x - fs * scale; x1 = dot.x + fs * scale; }
    const px = ctx.getImageData(0, 0, tw, th).data;
    const n = tw * th;
    const mask = new Float32Array(n), grid = new Float32Array(n);
    for (let i = 0; i < n; i++) mask[i] = px[i * 4 + 3] / 255;
    // a liquid outline: blur the letters and cut at half. Corners round off and joins fill in like a fillet,
    // as a liquid would; the blurred value (g) also gives a smooth, anti-aliased edge in the shader.
    const goo = boxBlur(Float32Array.from(mask), tw, th, Math.max(1, Math.round(fs * scale * (opts.goo ?? 0.03))), 3);
    const solid = new Float32Array(n);
    for (let i = 0; i < n; i++) { solid[i] = goo[i] < 0.5 ? 0 : 1; grid[i] = solid[i] ? 1e12 : 0; }
    edt(grid, tw, th);
    const R = fs * scale * (opts.inflate ?? 0.085);
    const raw = new Float32Array(n);
    for (let i = 0; i < n; i++) raw[i] = grid[i] > 0 ? Math.min(Math.max(Math.sqrt(grid[i]) - 0.5, 0) / R, 1) : 0;
    // soften the inside (the stroke's spine would crease) but keep the edge sharp: that's where the rim is
    const soft = boxBlur(Float32Array.from(raw), tw, th, Math.max(1, Math.round(R * 0.3)), 2);
    // the pixel distance steps by up to half a pixel, which shows as hatching on a steep rim: a 2 px blur
    // smooths that and keeps the rim sharp; further in, the wider blur takes over
    const fine = boxBlur(Float32Array.from(raw), tw, th, Math.max(1, Math.round(R * 0.07)), 2);
    const dist = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (!solid[i]) continue;
      const f = fine[i], k = Math.min(1, Math.max(0, (f - 0.15) / 0.35)), w = k * k * (3 - 2 * k);
      dist[i] = f + (soft[i] - f) * w;
    }
    const shadow = boxBlur(solid, tw, th, Math.max(1, Math.round(fs * scale * 0.05)), 3);
    const data = new Float32Array(n * 4);
    // the texture is half-float: its rounding, amplified into the normals, shows as grain where the dark line
    // crosses a gentle slope. The remainder goes in alpha (x1024) and the shader adds it back.
    for (let i = 0; i < n; i++) { const d = dist[i], h = f16(d); data[i * 4] = h; data[i * 4 + 1] = goo[i]; data[i * 4 + 2] = shadow[i]; data[i * 4 + 3] = (d - h) * 1024; }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, tw, th, 0, gl.RGBA, gl.FLOAT, data);

    canvas.width = Math.round(W * dpr); canvas.height = Math.round(Hh * dpr);
    canvas.style.cssText = `position:absolute;left:${-padL}px;top:${-padT}px;width:${W}px;height:${Hh}px;pointer-events:none;`;
    Object.assign(g, { scale, pad: [padL, padT, padR, padB], fs, R, box: [x0, capTop, x1, base], dot, tw, th, W, H: Hh, goo });
    return true;
  }

  function draw() {
    if (!g.tw) return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1i(U.u_tex, 0);
    gl.uniform2f(U.u_tsize, g.tw, g.th);
    gl.uniform1f(U.u_R, g.R);
    gl.uniform1f(U.u_time, state.time);
    gl.uniform2f(U.u_mouse, state.mouse[0], state.mouse[1]);
    if (state.pour) gl.uniform3f(U.u_pour, ...toTex(state.pour.x, state.pour.y), state.pour.r * g.scale);
    else gl.uniform3f(U.u_pour, 0, 0, -1);
    if (g.dot) {
      const d = dotNow();
      const at = state.dropAt ? toTex(state.dropAt.x, state.dropAt.y) : [d.x, d.y];
      gl.uniform4f(U.u_drop, d.x, d.y, at[0], at[1]);
      gl.uniform1f(U.u_dropR, d.r);
    } else gl.uniform1f(U.u_dropR, 0);
    gl.uniform1f(U.u_sweep, state.sweep);
    gl.uniform4f(U.u_box, ...g.box);
    gl.uniform1f(U.u_dark, dark);
    gl.uniform1f(U.u_ripple, state.ripple);
    const gr = state.grab;
    if (gr) { gl.uniform4f(U.u_grab, ...toTex(gr.ax, gr.ay), ...toTex(gr.x, gr.y)); gl.uniform1f(U.u_grabR, gr.r * g.scale); }
    else gl.uniform1f(U.u_grabR, 0);
    const pr = state.press;
    if (pr && pr.depth > 0.001) gl.uniform4f(U.u_press, ...toTex(pr.x, pr.y), pr.r * g.scale, pr.depth);
    else gl.uniform4f(U.u_press, 0, 0, 1, 0);
    const rings = state.rings.slice(-6);
    ripBuf.fill(0);
    rings.forEach((r, i) => { const [x, y] = toTex(r.x, r.y); ripBuf.set([x, y, r.t0, r.a], i * 4); });
    gl.uniform4fv(U.u_rip, ripBuf);
    gl.uniform1i(U.u_nrip, rings.length);
    gl.uniform2f(U.u_ripk, g.fs * g.scale * 0.11, g.fs * g.scale * 1.1);
    const on = cam && camTex ? state.cam : 0;
    gl.uniform1f(U.u_camOn, on);
    if (on > 0) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, camTex);
      // a new frame only: the picture is never read back, it goes from the video straight to the GPU
      if (cam.readyState >= 2 && cam.videoWidth && cam.currentTime !== camT) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cam);
        gl.generateMipmap(gl.TEXTURE_2D);   // for the softening (the sampling bias), and no shimmer where strokes squeeze it
        camT = cam.currentTime; camW = cam.videoWidth; camH = cam.videoHeight;
      }
      gl.activeTexture(gl.TEXTURE0);
      // where a stroke sits moves its reflection a little (k: how much of the picture the word spans; stretch: taller)
      const c = opts.cam || {}, kx = c.k ?? 0.12, bw = g.box[2] - g.box[0], bh = g.box[3] - g.box[1];
      gl.uniform2f(U.u_camK, kx, kx * (camW / camH) * (bh / bw) * (c.stretch ?? 1));
      gl.uniform4f(U.u_camB, c.bend ?? 0.45, c.bendY ?? 0.5, c.centre ?? 0.4, c.contrast ?? 1.3);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  // show a camera (a playing <video>) in the chrome; null takes it away. Mix it in with state.cam (0..1).
  function setCamera(video) {
    cam = video || null; camT = -1;
    if (cam && !camTex) {
      camTex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, camTex);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([200, 200, 205, 255]));
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.activeTexture(gl.TEXTURE0);
    }
  }
  // the period now (texture px): state.dotScale swells it, and it rises so it keeps sitting on the baseline
  function dotNow() {
    const k = state.dotScale ?? 1, lift = g.dot.r * (k - 1);
    return { x: g.dot.x + lift * 0.6, y: g.dot.y - lift, r: g.dot.r * k };
  }
  // CSS px relative to the element -> texture px
  function toTex(x, y) { return [(x + g.pad[0]) * g.scale, (y + g.pad[1]) * g.scale]; }

  // raster() is the costly part (~0.2 s at 2x): skip the observer's first call (nothing changed yet) and wait
  // for a resize to settle
  let pending = 0, size = '';
  const ro = new ResizeObserver(() => {
    const r = el.getBoundingClientRect();
    if (Math.round(r.width) + 'x' + Math.round(r.height) === size) return;
    clearTimeout(pending); pending = setTimeout(() => { raster(); draw(); }, 150);
  });
  ro.observe(el);
  raster();

  return {
    state,
    draw,
    raster,
    setCamera,
    get camera() { return cam; },
    el,
    canvas,
    // where the period is (at rest; swollen while the camera is on), in CSS px relative to the element
    get dot() { if (!g.dot) return null; const d = dotNow(); return { x: d.x / g.scale - g.pad[0], y: d.y / g.scale - g.pad[1], r: d.r / g.scale }; },
    get fs() { return g.fs; },
    // is this point (CSS px relative to the element) on the chrome? (a little outside the edge counts)
    hit(x, y) {
      if (!g.goo) return false;
      const tx = Math.round((x + g.pad[0]) * g.scale), ty = Math.round((y + g.pad[1]) * g.scale);
      return tx >= 0 && ty >= 0 && tx < g.tw && ty < g.th && g.goo[ty * g.tw + tx] > 0.3;
    },
    // where a drop may go: the canvas, in CSS px relative to the element
    get bounds() { return { x0: -g.pad[0], y0: -g.pad[1], x1: g.W - g.pad[0], y1: g.H - g.pad[1] }; },
    get box() { return { x0: g.box[0] / g.scale - g.pad[0], top: g.box[1] / g.scale - g.pad[1], x1: g.box[2] / g.scale - g.pad[0], base: g.box[3] / g.scale - g.pad[1] }; },
  };
}
