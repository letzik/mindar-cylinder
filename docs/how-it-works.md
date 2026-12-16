# How the cylindrical tracking works

MindAR's image pipeline has two halves. **Detection** finds the target in a frame
from scratch (FREAK-like features matched against the `.mind` file, then a
homography). **Tracking** follows it frame to frame (template matching of
tracking points around where the previous pose projects them, then a pose
refine). Both assume a flat picture. This fork keeps the pipeline and the `.mind`
format and changes the geometry underneath.

## The model

A target pixel `(u, v)` of an image `w` pixels wide is placed on a cylinder of
radius `R` (in target pixels):

```
phi = (u - phase·w) / w · arc          arc = targetWidth / circumference · 2π
x   = phase·w + R · sin(phi)
y   = v
z   = R · (1 − cos(phi))               (z grows away from the camera)
```

so the column at `phase` touches the plane z = 0 and the rest curves away. `R`
and `arc` come from the calibration (`src/image-target/utils/cylindrical.js`,
`mapToCylinder`). The circle lives in X/Z on purpose: MindAR's model-view and
A-Frame post-matrices apply a height correction that assumes Y is the raw pixel
row.

## Tracking

- The tracker projects tracking points through the cylinder instead of the plane,
  in both the CPU path and the WebGL kernel (the kernel is keyed by the
  calibration, so URL overrides reach it).
- Pose: the upstream estimator fits a homography and decomposes it, which only
  works for coplanar points. For curved points the fork solves PnP on the 3D
  cylinder points (`estimation/cylindrical-pose.js`). When the visible strip is
  narrow, the points are nearly coplanar and PnP becomes ill-conditioned, so a
  homography-seeded 3D refine (`refine-estimate.js`) starts from the planar
  answer and lets the curvature pull it in.
- **Gravity lock.** A strip of label is consistent with the bottle leaning
  toward or away from you; the image alone barely separates these. Bottles
  stand upright, so with a gravity vector from the phone (`gyro-hold` supplies
  it) the solve constrains the cylinder axis to world-up (`estimation/gravity.js`).
  This is the largest single accuracy win when the camera looks down at the
  bottle.
- Jump gates on translation and rotation reject single-frame flips; the anchor
  is smoothed with a quaternion filter rather than per-element matrix filtering
  (which shrinks the model while it turns).
- After a short loss the tracker first tries to re-track from the last pose,
  before falling back to full detection.

## Detection

- Matches are verified with a cylinder model as well as the planar homography;
  a wide-angle view of a curved label keeps many more inliers that way (see
  `test/detection-verify.test.mjs`).
- The detector runs both on a crop that moves round the frame (upstream) and on
  the whole frame, and biases the crop to where the label was last seen.
- Warm-up waits until the pose is stable (`warmupJitter`) rather than for a
  fixed number of frames, so content does not appear in a wrong pose for a
  moment and then jump.

## Camera

`getUserMedia` asks for 1280 px wide (more texture at arm's length; override
with `cameraWidth`). On iOS the default rear camera is often a virtual
multi-lens device that swaps lenses on its own as you move closer, which looks
to the tracker like the target jumped. The fork enumerates cameras and prefers
the physical wide lens (`window.__mindarCamParam` overrides it).

## What is not modelled

- Tapered or curved-profile labels (a cone, a shoulder). The occluder can follow
  a profile; the tracker assumes a straight cylinder.
- More than one cylinder geometry per page.
- Non-rigid labels (a pouch, a crumpled can).

All changes in `src/` are marked with `CYLINDRICAL FORK:` comments, which is
also the quickest way to find them.
