# mindar-cylinder

Web AR for labels wrapped around bottles and cans. Point a phone at the label and
your 3D content stands next to the bottle, walks behind it, and stays put while
you move around: no app, just a web page.

It is a fork of [MindAR](https://github.com/hiukim/mind-ar-js) (v1.2.5) whose image
tracker understands that the target is **curved**, plus A-Frame components for
packaging AR and a **studio** that sets everything up in the browser.

<img src="docs/img/studio.jpg" alt="The studio: label crop with tracking points on the left, virtual bottle preview on the right" width="100%">

## Why a fork

Stock MindAR treats every target as a flat picture. Wrap that picture round a
bottle and only a narrow strip facing the camera still looks flat, so recognition
needs you to aim straight at one spot, the pose comes out tilted or at the wrong
depth, and tracking drops as soon as you walk round the bottle. This fork models
the label as a cylinder through the whole pipeline:

- **Tracking** maps every feature point onto the cylinder (CPU and GPU paths) and
  solves the 3D pose with those curved points.
- **Detection** verifies matches with a cylinder model as well as the planar one,
  scans the whole frame as well as a moving window, and biases the search to where
  the label was last seen.
- **Pose** uses PnP for curved points, plus a homography-seeded 3D refine that
  rescues the nearly-coplanar case. With a gyroscope it locks the bottle axis to
  vertical (bottles stand upright), which removes the tilt and depth ambiguity.
- **Stability**: warm-up on pose stability, re-tracking from the last pose after a
  short loss, translation *and* rotation jump gates, quaternion smoothing (no more
  squashed models mid-blend).
- **Camera**: asks for 720p and avoids the iOS "virtual" multi-lens cameras that
  switch lenses by themselves and drop the track.

Flat targets still use the upstream pose path (covered by a test). Face tracking
is untouched upstream code.

## Quick start

### 1. Try the demo

Print [`examples/cylinder-demo/assets/demo-label-a4.pdf`](examples/cylinder-demo/assets/demo-label-a4.pdf)
at 100 %, cut out the 200 × 90 mm label and wrap it round a can (about 66 mm
across) with the FRONT box facing you. Then open the demo page on your phone, or
run it on your computer with a **simulated camera** (`?sim=1`), which renders a
virtual can instead of using the webcam:

<img src="docs/img/simulated-camera.jpg" alt="Demo content tracked on the simulated camera" width="480">

### 2. Make your own with the studio

```bash
git clone https://github.com/letzik/mindar-cylinder.git
cd mindar-cylinder
npm install
npm run serve          # builds, then serves http://localhost:8080
```

Open <http://localhost:8080/studio/> and follow the four steps:

1. **Bottle and label**: the flat label artwork, its size in mm, how high it sits,
   and the bottle's circumference (measure it with a strip of paper).
2. **Target area**: drag a box over the most detailed part of the label and mark
   the front. Compile: the green dots are the tracking points it found.
3. **Content**: your `.glb` (placed in millimetres: angle round the bottle,
   distance, height), an optional narration that drives the animation, occlusion
   by the bottle, gyro hold, a tap-to-open link.
4. **Test and export**: test with the simulated camera or a real one, then export
   a static site (`.zip`) to upload to any HTTPS host.

Everything stays in your browser. Full guide: [docs/studio.md](docs/studio.md).

### 3. Or write the page yourself

```html
<script src="https://cdn.jsdelivr.net/npm/aframe@1.7.0/dist/aframe-master.min.js"></script>
<script src="mindar-image-aframe.prod.js"></script>          <!-- this fork, from dist/ -->
<script src="https://cdn.jsdelivr.net/npm/aframe-extras@7.5.3/dist/aframe-extras.min.js"></script>
<script src="mindar-cylinder-components.js"></script>        <!-- from components/ -->

<a-scene mindar-image="imageTargetSrc: target.mind; circumference: 207.3; targetWidth: 120; phase: 0.5"
         vr-mode-ui="enabled: false" device-orientation-permission-ui="enabled: false">
  <a-camera position="0 0 0" look-controls="enabled: false"></a-camera>
  <a-entity mindar-image-target="targetIndex: 0" gyro-hold>
    <!-- from here on: millimetres, origin on the bottle axis at its base -->
    <a-entity cylinder-space="targetCenterHeight: 57">
      <a-entity cylinder-occluder="height: 115"></a-entity>
      <a-entity rotation="0 30 0">
        <a-entity position="0 0 75" gltf-model="url(model.glb)" fit-height="height: 60"
                  animation-mixer></a-entity>
      </a-entity>
    </a-entity>
  </a-entity>
</a-scene>
```

The studio's **Copy A-Frame snippet** button writes this for your project.
iOS needs a tap before camera, sound and motion sensors start: call
`MINDARC.unlock()` in your Start button's click handler (see
[components](docs/components.md)).

## Documentation

- [Studio guide](docs/studio.md)
- [Calibration: measuring a bottle and a label](docs/calibration.md)
- [Components and API reference](docs/components.md)
- [How the cylindrical tracking works](docs/how-it-works.md)
- [Testing: unit tests, simulated camera, phones](docs/testing.md)

## Limits

- One cylinder geometry per page (the calibration is global); several targets on
  the same bottle shape are fine.
- The label must sit on a straight-walled part of the bottle. Strongly tapered
  labels (cones) are not modelled.
- No world tracking: when the label leaves the view, gyro hold keeps the content
  for about 1.5 s (rotation only), then it hides.
- Recognition needs texture. A plain logo on a single colour will not track well;
  the studio's point count tells you before you print.

## Credits and license

MIT, like the original. Built on [MindAR](https://github.com/hiukim/mind-ar-js) by
HiuKim Yuen; if MindAR is useful to you, consider supporting its author. The
cylindrical tracking, the components and the studio are by Oleksii Boichenko.
See [LICENSE](LICENSE) and [CHANGELOG.md](CHANGELOG.md).
