---
name: liquid-chrome
description: Make a word on a web page into liquid, mirror-like chrome (mercury) with WebGL2 that visitors can touch, pull drops out of, see their own camera reflected in, and retype. Use when someone asks for chrome, liquid metal, mercury or a shiny 3D wordmark or hero text on a site (a Stets site or any static page), or wants that look closer to a reference.
---

# Liquid chrome text

Two scripts, no dependencies, in `assets/`:
- `liquid-chrome.js`: the library. `liquidChrome(el, opts)` puts a WebGL2 canvas over an element's text and draws it as
  chrome. The real text stays in the DOM (search engines, screen readers, layout). Returns `{ state, draw, raster,
  setCamera, hit, dot, box, bounds, fs }`, or `null` without WebGL2 (keep a CSS fallback).
- `chrome-page.js`: the page around it. `startChrome()` finds `[data-chrome="light"]` (and `[data-chrome="dark"]`, made when it
  comes near), pours the chrome in, and wires touch, the glare, the camera button (`[data-camera-box]`) and the word
  field (`[data-word-box]`). Copy and rename it; it is the example, not a framework.
- `example.html`: the smallest page that works. Serve it over http (a module), not as a file.

## On a Stets site (Astro)
- Put both scripts in `src/scripts/` and start them from a `<script>` in the page: `import { startChrome } from
  '@/scripts/chrome-page.js'; startChrome();` (Astro bundles it). Big files go over the files endpoint
  (`get_upload_instructions`), not through apply_changes' content.
- Or put them in `public/` and start them with `<script type="module" is:inline>` **inside** the layout's slot, never
  after `</Layout>` (it would land after `</html>`).
- The camera: site.json `"permissions": ["camera"]` (Stets switches the camera off on every site unless asked).

## How it is drawn (change these with care)
1. Rasterise the text per character, fattened by a small stroke (`fat`, 0.02 of the font size).
2. **Liquid outline:** box-blur the mask and cut at 0.5 (`goo`, 0.03): corners round off, joins get fillets, stroke
   ends swell into bulbs. This is most of "liquid".
3. Inside distance (EDT) / R (`inflate`, 0.085) → a round height profile. Blur it twice: fine near the edge (no stair
   steps on the rim), soft inside (no crease on the spine). Store it half-float with the rounding remainder in a
   second channel (otherwise grain in the dark band).
4. **Shade as a mirror of a room**, not a gradient: sky (white, a grey band with a hint of blue, upright window
   strips), one thin dark horizon line (`line`), a warm floor (the page's paper), darker side walls, a thin grey rim
   where the surface turns away (`rim`), two speculars. The horizon line bending round every stroke is what reads as
   mercury. `tilt` (0.9) sets how much the surface's slope moves it.
5. The final period is a separate drop (a sphere of its own radius): it can be pulled out and swell into a mirror ball.

## Interaction (chrome-page.js)
- `hit(x, y)` on the CPU mask: a press only grabs on a letter. Press and drag pulls a drop out of any letter (a second
  drop SDF joined to the height with max), with resistance (tanh) and inside the canvas; let go: it springs back with
  a ring. The period drags the same way.
- Rings (up to 6, uniforms) where a mouse moves over the letters; a soft dent under the mouse; the reflection leans
  toward the pointer. A finger gets the pull, the period, the lean and a ring where it presses.
- Input always draws a frame itself (no loop runs under reduced motion, in a frozen still, or off-screen).
  Pointer capture on down; release on up, cancel and lost capture. `touch-action: none` on the word only.
- Reduced motion: no rings, no tilt, no glare, time frozen; the dent and the pull stay.
- The glare: a slanted band every 7 s (and right after a new word or the camera), moved by the reflection so it
  bends round the strokes, a sharp core, a soft halo, a faint prism at its edges (`glareBend`, `glareWidth`).

## The camera ("see yourself in the chrome")
- A button, never on load. `getUserMedia({ video: { facingMode: 'user' } })`, a detached muted `<video>`, frames to a
  texture (`setCamera(video)`), mipmapped and sampled with a bias so it is as soft as the room (`cam.blur`, 1.8; the
  ball gets 0.6: your face is the point). Mirrored. Each stroke reflects the whole picture squeezed, like a spoon.
- Say on the page that nothing is recorded or sent, and keep that true: the picture never leaves the GPU. Stop the
  tracks when turned off, on pagehide and when the tab is hidden (the camera light must go out).
- Show the button only where it can work: a secure context, and not blocked by Permissions-Policy
  (`document.featurePolicy` in Chrome; other browsers will show it and the press says "wasn't allowed").
- **On Stets:** sites send `Permissions-Policy: camera=()` unless site.json has `"permissions": ["camera"]` (and
  `"geolocation"` for location); read_guide("start") says how.

## Your own word
A text field sets the word's text node (`node.data`, never `el.textContent`: that removes the canvas), keeps the final
period, caps the length (14), falls back to a default when empty, scales the font down to fit the section
(`white-space: nowrap` on the word, or a space wraps it), then `raster()` (~0.2 s at 2x: debounce 250 ms) and a glare.
Nothing leaves the page. Don't put the word in the URL without deciding that on purpose (anyone could then make the
site show any text).

## Checking it
- `?t=<seconds>` freezes a moment; `?demo=drop|dot|rings|press` one touch; `?sweep=0..1` the glare in place.
- Headless Chrome stills need SwiftShader (`--use-angle=swiftshader --enable-unsafe-swiftshader`); a fake camera:
  `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-video-capture=clip.y4m`
  (`ffmpeg -i clip.mp4 -t 3 -r 15 -vf scale=640:480 -pix_fmt yuv420p clip.y4m`, from a clip you may use: a drawn
  character works well; never a real person's face without their yes).
- Look at it at 1:1, not downscaled (downscaled stills lie about weight and grain). Check 390 px wide, reduced motion,
  `--disable-webgl` (the CSS fallback), a real GPU's frame rate with a drop held, and a real finger on a phone.
- Raster cost: skip the ResizeObserver's first call, debounce resizes, make a second chrome only when it comes near.

## Pitfalls we hit
Weight 700 closes the e and a (650 doesn't); letters melting together → more letter-spacing (0.04em, 0.055em on a
phone); thick black rims look cheap (grey and thin); a flat screen-space glare looks painted on; Astro drops the space
between two spans (`{' '}`); a 1 px text-stroke fallback traces a variable font's overlapping contours (use a shadow).
