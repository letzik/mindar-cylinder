# Testing

## Unit tests

```bash
npm test                 # node --test test/*.test.mjs
```

- `tracking-regression.test.mjs` checks that a flat target still gives the
  upstream pose (the fork must not change flat tracking), that synthetic
  cylinder views of known pose are recovered across viewing angles, and that
  the worker receives the calibration.
- `detection-verify.test.mjs` checks the cylinder-aware match verification: no
  change for a flat view, more inliers than the planar model for a wide-angle
  view of a curved label.

They run on the CPU (`@tensorflow/tfjs`), with no browser and no `canvas`.

## Simulated camera

Any page built from `tools/studio/runtime` (the demo, the studio's tests, an
exported site) accepts `?sim=1`. It replaces the camera with a three.js
rendering of the bottle wearing your label, orbiting it ±35°, 8–28° above it,
230–330 mm away. Add `?debug=1` for the on-screen counters.

`tools/e2e.mjs` runs such a page in headless Chrome and reports whether, how
soon and how steadily the target was tracked:

```bash
npm run build && npm run site
npx serve site -l 8080 &
node tools/e2e.mjs "http://localhost:8080/demo/?sim=1&debug=1" 40 e2e-out
# {"firstFoundAfterS":3,"visibleShare":0.95,"exceptions":0,...}
```

It needs Node 22+ and Chrome (set `CHROME=/path/to/chrome` if it is not in a
standard place). Exit code 1 if the target was never found or the page threw.
Screenshots, `samples.json` and `log.txt` land in the output directory.

The simulated camera is an integration check (target, calibration, components
and placement agree); it has no motion blur, autofocus or real light.

## On a phone

Camera access needs HTTPS (or `localhost`). Options:

- push to GitHub Pages / Netlify and open the URL on the phone;
- any HTTPS tunnel to your local server (for example `cloudflared tunnel --url http://localhost:8080`).

Useful parameters on the device: `?debug=1` (counters), the calibration
overrides `?circumference=&labelwidth=&phase=`, `?gyro=0` / `?gravlock=0` to
compare without the gyroscope.

Things worth checking on real hardware: first recognition from 30–40 cm,
walking 90° round the bottle, a quick look away and back (gyro hold), low light,
and that the content sits on the table (target centre height).

## Compiling targets from the command line

The studio compiles in the browser. For scripts, `tools/compile-target.mjs`
compiles a `.mind` from a raw 8-bit grayscale file without `canvas`:

```bash
magick label.png -colorspace gray -depth 8 gray:label.raw
magick identify -format "%w %h" label.png > label.dims
node tools/compile-target.mjs label.raw label.dims label.mind
```
