# Changelog

## 0.1.0 (unreleased)

First release as `mindar-cylinder`, forked from MindAR 1.2.5.

- Cylindrical image targets: calibration (`circumference`, `targetWidth`,
  `phase`), cylinder-aware tracking (CPU and WebGL), PnP and homography-seeded
  3D pose, gravity-locked upright solve, cylinder-aware detection verification,
  whole-frame and priority-crop detection, re-tracking after short losses,
  rotation jump gate, quaternion smoothing, stable-pose warm-up.
- Camera: 1280 px default width, physical-lens selection on iOS.
- `targetFound` / `targetLost` follow the tracker state.
- Components: `cylinder-space`, `cylinder-occluder`, `fit-height`, `gyro-hold`,
  `ar-narration`, `tap-to-open`, `blob-shadow`, `env-lighting`, `debug-hud`,
  `MINDARC.unlock()`.
- Studio: label and bottle setup, target crop and in-browser compile, 3D preview,
  model placement in millimetres, simulated-camera test, static-site export.
- Demo label (printable PDF) and demo site; headless e2e runner; node tests.
