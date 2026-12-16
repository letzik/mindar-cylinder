# Components and API

## The tracker bundle

`dist/mindar-image-aframe.prod.js` is a drop-in replacement for MindAR's
`mindar-image-aframe.prod.js` (same A-Frame components, same `.mind` files).
Build it with `npm run build`.

### `mindar-image` (on `<a-scene>`)

All upstream properties, plus:

| Property | Default | |
|---|---|---|
| `circumference` | -1 (keep) | Bottle circumference, mm. |
| `targetWidth` | -1 (keep) | Physical width of the compiled target image, mm. |
| `phase` | -1 (keep) | Front column of the target, 0–1. |
| `warmupJitter` | -1 (= 0.12) | How still the pose must be (fraction of depth per frame) before content shows. |
| `cameraWidth` | -1 (1280) | Requested camera width in px; 0 = browser default. |
| `debug` | false | Publish per-frame tracking data (costs frame time). Also `?debug=1`. |

"Keep" means: use `window.__mindarCal` if the page set it before loading the
bundle, otherwise the built-in default (188.5 mm circumference, 120 mm target, phase 0.5). URL
parameters `?circumference=&labelwidth=&phase=` override everything, for tuning
on a device.

### `mindar-image-target`

Unchanged, except that `targetFound` / `targetLost` now follow the tracker's
state rather than the anchor's visibility, so a component that keeps the anchor
visible (gyro hold) does not swallow the next `targetFound`.

### JavaScript

```js
MINDAR.IMAGE.setCylinderCalibration({circumferenceMM, targetWidthMM, phaseU});
MINDAR.IMAGE.getCylinderCalibration();   // + arcAngleDeg
MINDAR.IMAGE.Compiler                    // upstream browser compiler (.mind)
```

The controller (`sceneEl.systems['mindar-image-system'].controller`) has three
optional hooks, which `gyro-hold` fills in:

| Field | |
|---|---|
| `gravityUp` | `{x, y, z, t}`: world up in the A-Frame camera frame, `t = performance.now()`. Ignored when older than 500 ms. Enables the upright pose solve. |
| `poseValidator` | `(matrix16) => boolean`: reject a candidate pose before it is adopted. |
| `tiltHintDeg` | Camera elevation; relaxes the tracker's similarity bar under steep views. |

Debug globals (read-only): `window.__mindarCalibration`, `__mindarDet`
(detection counters), `__mindarDebug` (per-frame tracking, when `debug` is on),
`__camSettings`, `__camInfo` (lens choice).

Camera overrides, set before AR starts: `window.__mindarCamWidth` (px),
`window.__mindarCamParam` (`'off'` | device index | label text).

## `components/mindar-cylinder-components.js`

Load after A-Frame and the bundle. No dependencies; `animation-mixer` (from
aframe-extras) is only needed for animated models.

### `cylinder-space`

Re-expresses the anchor as a bottle frame in millimetres: origin on the axis at
the base, +Y up, +Z through the front column. Follows calibration changes live.

| Property | Default | |
|---|---|---|
| `targetCenterHeight` | 60 | Height of the compiled target's vertical centre above the base, mm. |

Emits `cylinder-space-changed` `{calibration, unitsPerMM}`.

### `cylinder-occluder`

Invisible depth mask shaped like the bottle (put inside `cylinder-space`).

| Property | Default | |
|---|---|---|
| `profile` | `''` | `"h r, h r, …"` in mm from the base up. Empty = straight cylinder. |
| `height` | 200 | Height of the straight cylinder. |
| `radius` | 0 | Cylinder radius; 0 = from the calibration. |
| `segments` | 40 | |
| `debug` | false | Show it translucent green. |

### `fit-height`

Scales a `gltf-model` to a height (parent units: mm in `cylinder-space`) and
stands its lowest point on y = 0, centred unless `center: false`. Measures posed
bounds, so skinned models work. `height: 0` only re-centres. Emits
`fit-height-applied`.

### `gyro-hold` (on `mindar-image-target`)

Keeps the anchor for a moment after a loss, driven by device rotation, and
supplies gravity to the tracker.

| Property | Default | |
|---|---|---|
| `maxDeg` | 20 | Stop holding after this much phone rotation. |
| `maxMs` | 1500 | Stop holding after this long. |
| `gravMaxDeg` | 50 | Reject poses whose bottle axis is further than this from vertical (0 = off). |
| `gravityLock` | true | Ask the tracker for upright poses. |

Emits `gyrohold-start`, `gyrohold-end` `{timedOut}`. URL: `?gyro=0`,
`?gravlock=0`, `?gravmax=<deg>`. The gravity guard turns itself off if it never accepts a pose
(a device with an unexpected sensor frame).

### `ar-narration`

Plays an `<audio>` while the target is visible and pins an `animation-mixer` to
it.

| Property | Default | |
|---|---|---|
| `src` | – | `#id` of the `<audio>`. |
| `mixer` | this entity | Entity with `animation-mixer`. |
| `offset` | 0 | Animation time = audio time − offset, s. |
| `rewind` | 1 | Step back this much after a real loss, s. |
| `lostDelay` | 1500 | Wait this long after a loss before pausing, ms. |
| `autoplay` | true | Start on `targetFound`. |

Methods `play()`, `pause()`, `replay()`. Events `narration-play`,
`narration-pause`, `narration-ended`, `narration-blocked` (the browser refused
to start the sound: show a button that calls `play()`). If the `<audio>` element
misbehaves (some iOS builds report duration 0), the same file is played through
Web Audio; `?audio=wa` / `?audio=el` force a path.

### `MINDARC.unlock()`

Call synchronously in the click handler that starts AR. Unlocks audio for every
`ar-narration` and asks iOS for motion-sensor permission. Returns a promise of
`{motion: 'granted' | 'denied' | 'not-required'}`.

### `tap-to-open`

Tap the content to stop AR and open a URL. Builds an invisible hit box round
`target` (raycasting skinned meshes is unreliable). Needs a raycaster on the
camera: `<a-camera cursor="rayOrigin: mouse" raycaster="objects: .tappable">`.

| Property | Default | |
|---|---|---|
| `url` | `''` | Also `?tapurl=`. |
| `target` | parent | Entity to wrap. |
| `margin` | 1.25 | Hit box enlargement. |
| `newTab` | false | |
| `whilePlaying` | – | Entity with `ar-narration`: only while it plays. |
| `debug` | false | Show the hit box. |

After returning with the back button the page reloads, so AR starts cleanly.

### `blob-shadow`

Soft contact shadow on y = 0 of its parent, following `target` (or the bones
named in `bones`, comma separated) and fading as they lift.
Properties: `target`, `bones`, `radius` (25), `opacity` (0.45), `liftFade` (10).

### `env-lighting` (on `<a-scene>`)

Procedural studio environment for PBR reflections (metals render nearly black
without one). Properties: `intensity` (1), `brightness` (1), `blur` (0.15).

### `debug-hud` (on `<a-scene>`, or `?debug=1`)

On-screen FPS, calibration, camera, detection and tracking counters, gyro state.
