import {match} from './matching.js';
import {mapToCylinder} from '../utils/cylindrical.js';

class Matcher {
  constructor(queryWidth, queryHeight, debugMode = false, projectionTransform = null) {
    this.queryWidth = queryWidth;
    this.queryHeight = queryHeight;
    this.debugMode = debugMode;
    // Needed so verification can model the target as a cylinder.
    this.projectionTransform = projectionTransform;
  }

  // tiltHintDeg: the camera's elevation relative to the (vertical) bottle,
  // taken from gravity. Bottles stand upright, so the phone's own pitch IS that
  // angle -- no vision needed. We SELECT the nearest variant rather than trying
  // them all, so per-frame cost does not grow with the number of variants.
  // Keyframes tagged tiltDeg === null are the original flat full-wrap ones and
  // stay eligible always: they are the only ones covering the back of the bottle.
  _eligible(keyframes, tiltHintDeg) {
    if (tiltHintDeg === null || tiltHintDeg === undefined) {
      return keyframes.map((k, i) => i).filter(i => keyframes[i].tiltDeg === null || keyframes[i].tiltDeg === undefined);
    }
    let bestTilt = null, bestErr = Infinity;
    for (const k of keyframes) {
      if (k.tiltDeg === null || k.tiltDeg === undefined) continue;
      const e = Math.abs(k.tiltDeg - Math.abs(tiltHintDeg));
      if (e < bestErr) { bestErr = e; bestTilt = k.tiltDeg; }
    }
    const out = [];
    for (let i = 0; i < keyframes.length; i++) {
      const t = keyframes[i].tiltDeg;
      if (t === null || t === undefined || t === bestTilt) out.push(i);
    }
    return out;
  }

  matchDetection(keyframes, featurePoints, tiltHintDeg) {
    let debugExtra = {frames: []};

    let bestResult = null;
    const eligible = this._eligible(keyframes, tiltHintDeg);
    debugExtra.eligible = eligible.length;
    debugExtra.tiltHintDeg = tiltHintDeg;
    for (const i of eligible) {
      const targetWidth = keyframes[i].width / keyframes[i].scale;
      const {H, matches, debugExtra: frameDebugExtra} = match({keyframe: keyframes[i], querypoints: featurePoints, querywidth: this.queryWidth, queryheight: this.queryHeight, debugMode: this.debugMode, projectionTransform: this.projectionTransform, targetWidth});
      debugExtra.frames.push(frameDebugExtra);

      if (H) {
	if (bestResult === null || bestResult.matches.length < matches.length) {
	  bestResult = {keyframeIndex: i, H, matches};
	}
      }
    }

    if (bestResult === null) {
      return {keyframeIndex: -1, debugExtra};
    }

    const screenCoords = [];
    const worldCoords = [];
    const keyframe = keyframes[bestResult.keyframeIndex];
    for (let i = 0; i < bestResult.matches.length; i++) {
      const querypoint = bestResult.matches[i].querypoint;
      const keypoint = bestResult.matches[i].keypoint;
      screenCoords.push({
        x: querypoint.x,
        y: querypoint.y,
      })
      // Consistent with the pose the cylindrical verification just solved.
      const kx = (keypoint.x + 0.5) / keyframe.scale;
      const ky = (keypoint.y + 0.5) / keyframe.scale;
      if (this.projectionTransform) {
        const p = unwarpVariant(keyframe, kx, ky);
        worldCoords.push(p
          ? mapToCylinder(p.px, p.py, keyframe.srcWidth)
          : mapToCylinder(kx, ky, keyframe.width / keyframe.scale));
      } else {
        worldCoords.push({x: kx, y: ky, z: 0});
      }
    }
    return {screenCoords, worldCoords, keyframeIndex: bestResult.keyframeIndex, debugExtra};
  }
}

/* Invert a tilt variant's warp: variant pixel -> original label pixel.
 *
 * A variant was rendered by projecting the wrapped label from elevation `ev`:
 *   U   = (x/(WD-1)*2 - 1) * R          horizontal screen offset
 *   zc  = -sqrt(R^2 - U^2)              depth of the near surface
 *   phi = atan2(U, -zc)                 angle round the bottle
 *   h   = V/cos(ev) + zc*tan(ev)        true height on the label
 * so the inverse is analytic. Returns null for the original flat keyframes,
 * which need no correction. */
const unwarpVariant = (kf, x, y) => {
  if (kf.tiltDeg === null || kf.tiltDeg === undefined) return null;
  const WD = kf.variantWidth, HD = kf.variantHeight;
  const Ws = kf.srcWidth, Hs = kf.srcHeight;
  const arc = kf.arcDeg * Math.PI / 180;
  const ev = kf.tiltDeg * Math.PI / 180;
  // Use the TRUE radius, not WD/2. The variant width is a rounded integer, so
  // re-deriving R from it introduces a sub-pixel error that propagates into
  // every world coordinate and therefore into the pose.
  const R = kf.radiusPx || WD / 2;
  const U = (x / (WD - 1) * 2 - 1) * R;
  const zc = -Math.sqrt(Math.max(R * R - U * U, 0));
  const phi = Math.atan2(U, -zc);
  const V = (y / (HD - 1) - 0.5) * Hs;
  const h = V / Math.cos(ev) + zc * Math.tan(ev);
  return { px: Ws * (phi / arc + 0.5), py: h + Hs / 2 };
};

export {
  Matcher,
  unwarpVariant
}
