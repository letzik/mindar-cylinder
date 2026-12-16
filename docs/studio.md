# Studio guide

The studio (`tools/studio/`, served at `/studio/` by `npm run serve` and on the
project's GitHub Pages site) builds a complete AR page for one bottle. It runs
entirely in the browser: images, models and sound are never uploaded. Your work
is saved automatically in this browser (IndexedDB) and comes back after a reload;
**Export site** gives you a portable `.zip`, and **Open .zip** loads one back.

The right half is a preview: a virtual bottle with your label wrapped exactly as
the tracker assumes, and your content placed through the same components the AR
page uses. Drag to orbit, scroll to zoom, or use the Front / Side / Top / Back
buttons.

## 1. Bottle and label

| Field | What to enter |
|---|---|
| Label image | The flat artwork of the label, as printed (PNG or JPG). Use the print file, not a photo of the bottle. |
| Label width / height, mm | The printed size. Height fills in from the image's aspect when you load it. |
| Label bottom above base, mm | Height of the label's lower edge above the surface the bottle stands on. |
| Circumference, mm | Around the bottle where the label is. Wrap a paper strip round it, mark the overlap, measure. Or type the diameter. |
| Bottle height, mm | For the occluder and the preview. |
| Bottle shape | Straight (cans, jars), longneck, stubby, or a custom profile: `height radius` pairs in mm from the base up, e.g. `0 30.5, 115 30.5, 150 17, 205 12, 224 12`. |

The note under the fields says how much of the bottle the label wraps. More than
360° means the two numbers disagree.

## 2. Target area

The target is the part of the label the tracker learns. You rarely want the whole
label:

- **120–220° of the bottle works best.** A full wrap makes the far ends of the
  picture very oblique from any viewpoint and recognition slows down.
- **Pick the busiest area**: text, edges, contrast. Large flat colour fields and
  repeated patterns give few or ambiguous features.
- The **red line is the front**: the direction the content faces and the zero of
  the "around the bottle" angle. Move it with the Front slider.

Press **Compile target**. It takes a few seconds; the green dots are the tracking
points it found and the note rates them (45+ good, 25–45 fair, fewer: choose a
more detailed area). Changing the box or the image marks the target as stale; the
test and export buttons recompile automatically.

## 3. Content

- **Demo scene** shows three gems orbiting the bottle (good for checking that the
  occluder hides what passes behind it) and a sign at the front.
- **My model (.glb)**: glTF binary with any animations. Placement is in
  millimetres around the bottle:
  - *Around the bottle*: degrees from the front line, positive to the right.
  - *Distance from axis*: from the bottle's centre line (the bottle radius is in
    the note of step 1, so radius + 30 stands 30 mm off the surface).
  - *Height above base*: 0 = on the table.
  - *Turn model*: the model's own heading.
  - *Fit to height*: scales the model to this height and stands its lowest point
    on the spot; 0 keeps the model's own size times *Scale*.
  - *Animation clip*: all, none, or one of the clips found in the file.
- **Narration / sound**: plays while the label is visible, pauses (and steps back
  a second) when it is lost, and **drives the animation clock**, so speech and
  motion never drift. *Animation starts after* delays the animation relative to
  the sound. When the sound ends the page offers Replay.
- **Occluder**: an invisible bottle shape that hides content behind the real
  bottle. *Show occluder in preview* paints it green so you can check the fit.
- **Gyro hold**: keeps the content in place for a moment when tracking drops (the
  phone's rotation sensors carry it), and keeps poses upright.
- **Tap link**: tapping the model stops AR and opens the link.
- **Page texts**: title, start button, scanning hint.

## 4. Test and export

- **Test with simulated camera** opens the AR page with a rendered camera feed:
  a virtual bottle with your label, orbiting ±35°, 8–28° above it, 230–330 mm
  away. A debug panel shows detection and tracking counters. It proves the target,
  calibration and placement are consistent; it does not replace a phone test
  (no motion blur, no real lighting).
- **Test with this device's camera** opens the same page with the real camera.
  On a laptop that is the webcam; open the studio on a phone to test there (the
  page needs HTTPS, see [testing](testing.md)).
- **Export site (.zip)**: `index.html`, scripts, `project.json` and `assets/`.
  Upload the folder to any static HTTPS host (GitHub Pages, Netlify, your own
  server). Add `?sim=1` to its URL to test it with the simulated camera,
  `?debug=1` for the debug panel.
- **Copy A-Frame snippet**: the scene markup for your project, to paste into a
  page of your own.

## Tuning on a phone without re-exporting

The AR page accepts URL parameters that override the calibration, which is the
quickest way to check a measurement on the real bottle:

`?circumference=207&labelwidth=120&phase=0.5`: bottle circumference in mm,
width of the **compiled target area** in mm (not the whole label), and the front
column as a fraction of the target width.

Once a value works, put it back into the studio and export again.
