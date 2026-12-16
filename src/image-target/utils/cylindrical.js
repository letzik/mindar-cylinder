/**
 * Cylindrical target support -- single source of truth for the wrapped-label
 * geometry, shared by the tracker (CPU + GLSL), the estimator and aframe.js.
 *
 * CALIBRATION -- two DIFFERENT physical quantities; collapsing them is a real
 * bug (it over-stretches the angle by the seam gap):
 *   CIRCUMFERENCE_MM  the bottle's circumference where the label sits
 *   TARGET_WIDTH_MM   the physical width of the COMPILED target image, i.e. the
 *                     label (or the cropped part of it you compiled)
 * so the target spans arcAngle = TARGET_WIDTH_MM / CIRCUMFERENCE_MM * 360 deg.
 * Example: a 181 mm label on a 60 mm bottle (188.5 mm) spans 345.9 deg, not 360.
 *
 * PHASE_U picks which image column sits at phi=0, i.e. the anchor's reference
 * direction (the anchor origin lies on the label surface at that column, at
 * the target image's vertical centre). 0.5 = image centre.
 *
 * CONVENTION that matters: the circle component goes in X/Z, never X/Y.
 * controller.js's _glModelViewMatrix and three.js/aframe.js's postMatrix already
 * apply a height-based Y correction that assumes Y is the raw uncentred pixel
 * row. Putting the circle in X/Y instead produces a rotation-dependent wobble.
 *
 * The calibration is module-global: one page tracks one cylinder geometry.
 */

// Defaults describe a 60 mm diameter bottle with a 120 mm wide target. Always
// set your own (mindar-image attributes, MINDAR.IMAGE.setCylinderCalibration,
// window.__mindarCal or URL parameters).
let CIRCUMFERENCE_MM = 188.5;
let TARGET_WIDTH_MM = 120.0;
let PHASE_U = 0.5;

// Mutable via live ES-module bindings so ?circumference=&labelwidth=&phase=
// reach the GLSL kernel too (see tracker.js kernelKey).
const setCylinderCalibration = ({circumferenceMM, targetWidthMM, phaseU} = {}) => {
  if (typeof circumferenceMM === 'number' && circumferenceMM > 0) CIRCUMFERENCE_MM = circumferenceMM;
  if (typeof targetWidthMM === 'number' && targetWidthMM > 0) TARGET_WIDTH_MM = targetWidthMM;
  if (typeof phaseU === 'number') PHASE_U = phaseU;
  return getCylinderCalibration();
};

const getCylinderCalibration = () => ({
  circumferenceMM: CIRCUMFERENCE_MM,
  targetWidthMM: TARGET_WIDTH_MM,
  phaseU: PHASE_U,
  arcAngleDeg: (TARGET_WIDTH_MM / CIRCUMFERENCE_MM) * 360,
});

// Angle subtended by the printed label, in radians.
const arcAngleFor = (circumferenceMM, targetWidthMM) =>
  (targetWidthMM / circumferenceMM) * 2 * Math.PI;

// Cylinder radius expressed in TARGET-IMAGE PIXELS, so the mapping below stays
// in the same units the tracker and estimator already work in.
const radiusPxFor = (widthPx, circumferenceMM, targetWidthMM) =>
  (widthPx * (circumferenceMM / targetWidthMM)) / (2 * Math.PI);

/**
 * Map a flat target-image pixel to its 3D position on the cylinder.
 * y is passed through untouched (see the X/Z convention note above).
 */
const mapToCylinder = (px, py, widthPx,
                       circumferenceMM = CIRCUMFERENCE_MM,
                       targetWidthMM = TARGET_WIDTH_MM) => {
  const R = radiusPxFor(widthPx, circumferenceMM, targetWidthMM);
  const arcAngle = arcAngleFor(circumferenceMM, targetWidthMM);
  const phi = (px / widthPx - PHASE_U) * arcAngle;
  return {
    x: widthPx / 2 + R * Math.sin(phi),
    y: py,
    z: R * (1 - Math.cos(phi)),
  };
};

/**
 * Forward/inverse horizontal remap used to synthesise "how the label looks from
 * camera angle theta". Only monotonic while |phi - theta| <= 90deg -- beyond
 * that the surface folds and the warp is invalid. For a full 345.87deg wrap
 * (halfArc 172.9) that means variants must be built from NARROW CROPS.
 */
const warpedXFor = (phi, theta, phiMin, R) => R * (Math.sin(phi - theta) - Math.sin(phiMin - theta));
const phiForWarpedX = (x, theta, phiMin, R) => theta + Math.asin(x / R + Math.sin(phiMin - theta));

/**
 * Page-level overrides, applied in this order (later wins):
 *   window.__mindarCal = {circumferenceMM, targetWidthMM, phaseU}
 *     (declared before the bundle loads, keeps a target and its calibration
 *     together in one HTML file)
 *   URL ?circumference=<mm>&labelwidth=<mm>&phase=<0..1>
 *     (live tuning on a phone without editing the page)
 * Never throws: calibration parsing must not block startup.
 */
const applyPageOverrides = () => {
  if (typeof window === 'undefined') return getCylinderCalibration();
  try {
    if (window.__mindarCal) setCylinderCalibration(window.__mindarCal);
    const params = new URLSearchParams(window.location.search);
    const num = (k) => (params.has(k) ? parseFloat(params.get(k)) : undefined);
    const url = {circumferenceMM: num('circumference'), targetWidthMM: num('labelwidth'), phaseU: num('phase')};
    for (const k of Object.keys(url)) if (!(typeof url[k] === 'number' && isFinite(url[k]))) delete url[k];
    setCylinderCalibration(url);
  } catch (e) { /* ignore */ }
  window.__mindarCalibration = getCylinderCalibration();
  return window.__mindarCalibration;
};

export {
  applyPageOverrides,
  setCylinderCalibration,
  getCylinderCalibration,
  arcAngleFor,
  radiusPxFor,
  mapToCylinder,
  warpedXFor,
  phiForWarpedX,
};
