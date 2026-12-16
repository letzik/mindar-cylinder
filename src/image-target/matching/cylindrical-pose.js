/**
 * Cylinder-aware verification for the DETECTION stage.
 *
 * Upstream verifies a candidate match set by fitting a HOMOGRAPHY and counting
 * points that reproject within a few pixels. A homography is the correct model
 * for a plane and the wrong one for a label wrapped round a bottle: it can only
 * fit the narrow strip that happens to be near fronto-parallel, which is why
 * detection has only ever worked when aiming at phi=0, and why the same pose that sustains 40-50 TRACKED points can
 * yield zero MATCHED points -- the tracker knows about the cylinder and the
 * matcher does not.
 *
 * Here the model is the actual 6-DoF pose of the cylinder, solved with the same
 * RANSAC PnP already used (and verified) for the tracking bootstrap. Inliers are
 * scored by reprojecting through the curved surface.
 *
 * The second matching pass also needs the INVERSE direction -- given a query
 * pixel, which point on the label is it? A homography inverts trivially; a pose
 * does not, so unprojectToCylinder casts the camera ray into target space and
 * intersects it with the cylinder analytically.
 */
import {estimate, estimatePnP} from '../estimation/estimate.js';
import {mapToCylinder, getCylinderCalibration, arcAngleFor, radiusPxFor} from '../utils/cylindrical.js';

// Build cylindrical correspondences from keyframe/query matches.
// keypoint coords are in KEYFRAME pixels; divide by scale for target pixels.
const buildCorrespondences = (matches, keyframe, targetWidth) => {
  const screenCoords = [];
  const worldCoords = [];
  for (let i = 0; i < matches.length; i++) {
    const {querypoint, keypoint} = matches[i];
    const kx = (keypoint.x + 0.5) / keyframe.scale;
    const ky = (keypoint.y + 0.5) / keyframe.scale;
    worldCoords.push(mapToCylinder(kx, ky, targetWidth));
    screenCoords.push({x: querypoint.x, y: querypoint.y});
  }
  return {screenCoords, worldCoords};
};

const projectPoint = (pose, projectionTransform, w) => {
  const fx = projectionTransform[0][0], fy = projectionTransform[1][1];
  const cx = projectionTransform[0][2], cy = projectionTransform[1][2];
  const X = pose[0][0] * w.x + pose[0][1] * w.y + pose[0][2] * w.z + pose[0][3];
  const Y = pose[1][0] * w.x + pose[1][1] * w.y + pose[1][2] * w.z + pose[1][3];
  const Z = pose[2][0] * w.x + pose[2][1] * w.y + pose[2][2] * w.z + pose[2][3];
  if (!(Z > 1e-9)) return null;             // behind the camera
  return {x: fx * X / Z + cx, y: fy * Y / Z + cy};
};

/**
 * Solve the cylinder's pose from candidate matches. Returns null when the
 * consensus is too weak -- the same gates the tracking bootstrap uses.
 */
const computeCylindricalPose = ({matches, keyframe, projectionTransform, targetWidth, seedHomography}) => {
  if (matches.length < 6) return null;
  const {screenCoords, worldCoords} = buildCorrespondences(matches, keyframe, targetWidth);

  /* DETERMINISTIC seed-and-grow, deliberately NOT RANSAC.
   *
   * A RANSAC version of this worked but was unpredictable frame to frame:
   * with an affordable iteration count (24-32) each frame draws different
   * random minimal samples and lands on a different pose, so tracking quality
   * oscillated visibly. Raising the iteration count fixes the variance and
   * costs FPS we do not have.
   *
   * There is a better seed available for free: the planar fit. Its inliers are
   * the points near phi=0, where the flat approximation genuinely holds, and
   * they are already outlier-free. So:
   *   1. fit the cylindrical pose to the planar inliers (no sampling),
   *   2. re-score ALL matches against it -- this is where the wings of the
   *      label, which the homography could never explain, come back in,
   *   3. refit on the grown set and repeat once.
   * Same answer every frame for the same input.
   */
  const solveOn = (idx) => {
    if (idx.length < 6) return null;
    const sc = idx.map((i) => screenCoords[i]);
    const wc = idx.map((i) => worldCoords[i]);
    try {
      return estimatePnP({
        screenCoords: sc, worldCoords: wc, projectionTransform,
        opts: {ransacIters: 0,     // no sampling: fit all seed inliers
          inlierPx: 5, minInliers: 6, minInlierFrac: 0, maxMedianErrPx: 1e9},
      });
    } catch (e) { return null; }
  };

  const scoreAll = (pose, thresholdPx) => {
    const keep = [];
    for (let i = 0; i < worldCoords.length; i++) {
      const p = projectPoint(pose, projectionTransform, worldCoords[i]);
      if (!p) continue;
      const dx = p.x - screenCoords[i].x, dy = p.y - screenCoords[i].y;
      if (dx * dx + dy * dy <= thresholdPx * thresholdPx) keep.push(i);
    }
    return keep;
  };

  // seed = points the planar model already explains
  let seed = [];
  if (seedHomography) {
    for (let i = 0; i < matches.length; i++) {
      const {querypoint, keypoint} = matches[i];
      const d = seedHomography[6] * keypoint.x + seedHomography[7] * keypoint.y + seedHomography[8];
      if (Math.abs(d) < 1e-12) continue;
      const mx = (seedHomography[0] * keypoint.x + seedHomography[1] * keypoint.y + seedHomography[2]) / d;
      const my = (seedHomography[3] * keypoint.x + seedHomography[4] * keypoint.y + seedHomography[5]) / d;
      const ex = mx - querypoint.x, ey = my - querypoint.y;
      if (ex * ex + ey * ey <= 25) seed.push(i);
    }
  }
  if (seed.length < 6) {
    // No usable planar seed. Fall back to a bounded RANSAC, which is still
    // better than nothing, but this is the noisy path -- it should be rare.
    try {
      return estimatePnP({screenCoords, worldCoords, projectionTransform,
        opts: {ransacIters: 32, inlierPx: 5, minInliers: 6, minInlierFrac: 0, maxMedianErrPx: 1e9}});
    } catch (e) { return null; }
  }

  let pose = solveOn(seed);
  if (!pose) return null;
  for (let pass = 0; pass < 2; pass++) {
    const grown = scoreAll(pose, 6);
    if (grown.length < 6 || grown.length <= seed.length) break;
    const next = solveOn(grown);
    if (!next) break;
    pose = next;
    seed = grown;
  }
  return pose;
};

const findInlierMatches = ({pose, matches, keyframe, projectionTransform, targetWidth, threshold}) => {
  const t2 = threshold * threshold;
  const good = [];
  for (let i = 0; i < matches.length; i++) {
    const {querypoint, keypoint} = matches[i];
    const kx = (keypoint.x + 0.5) / keyframe.scale;
    const ky = (keypoint.y + 0.5) / keyframe.scale;
    const p = projectPoint(pose, projectionTransform, mapToCylinder(kx, ky, targetWidth));
    if (!p) continue;
    const dx = p.x - querypoint.x, dy = p.y - querypoint.y;
    if (dx * dx + dy * dy <= t2) good.push(matches[i]);
  }
  return good;
};

/**
 * Inverse of the projection: cast the camera ray for a query pixel into target
 * space and intersect it with the cylinder, returning KEYFRAME coordinates so
 * it is a drop-in replacement for the homography's HInv mapping.
 *
 * The cylinder implied by mapToCylinder is axis-aligned to Y, centred at
 * (W/2, *, R) with radius R -- since x = W/2 + R sin(phi) and z = R(1 - cos phi)
 * give (x - W/2)^2 + (z - R)^2 = R^2.
 */
const unprojectToCylinder = (pose, projectionTransform, sx, sy, targetWidth, keyframeScale) => {
  const fx = projectionTransform[0][0], fy = projectionTransform[1][1];
  const cx = projectionTransform[0][2], cy = projectionTransform[1][2];
  const cal = getCylinderCalibration();
  const R = radiusPxFor(targetWidth, cal.circumferenceMM, cal.targetWidthMM);
  const arcAngle = arcAngleFor(cal.circumferenceMM, cal.targetWidthMM);

  // ray direction in camera space
  const d = [(sx - cx) / fx, (sy - cy) / fy, 1];
  // pose maps world -> camera as R*w + t, so world dir = R^T d, centre = -R^T t
  const Rt = [
    [pose[0][0], pose[1][0], pose[2][0]],
    [pose[0][1], pose[1][1], pose[2][1]],
    [pose[0][2], pose[1][2], pose[2][2]],
  ];
  const t = [pose[0][3], pose[1][3], pose[2][3]];
  const e = [
    Rt[0][0] * d[0] + Rt[0][1] * d[1] + Rt[0][2] * d[2],
    Rt[1][0] * d[0] + Rt[1][1] * d[1] + Rt[1][2] * d[2],
    Rt[2][0] * d[0] + Rt[2][1] * d[1] + Rt[2][2] * d[2],
  ];
  const C = [
    -(Rt[0][0] * t[0] + Rt[0][1] * t[1] + Rt[0][2] * t[2]),
    -(Rt[1][0] * t[0] + Rt[1][1] * t[1] + Rt[1][2] * t[2]),
    -(Rt[2][0] * t[0] + Rt[2][1] * t[1] + Rt[2][2] * t[2]),
  ];
  // intersect with the cylinder in the XZ plane
  const ox = C[0] - targetWidth / 2, oz = C[2] - R;
  const A = e[0] * e[0] + e[2] * e[2];
  if (A < 1e-12) return null;
  const B = 2 * (ox * e[0] + oz * e[2]);
  const Cc = ox * ox + oz * oz - R * R;
  const disc = B * B - 4 * A * Cc;
  if (disc < 0) return null;                       // ray misses the bottle
  const sq = Math.sqrt(disc);
  let tt = (-B - sq) / (2 * A);                    // nearest surface first
  if (tt <= 0) tt = (-B + sq) / (2 * A);
  if (tt <= 0) return null;

  const wx = C[0] + tt * e[0], wy = C[1] + tt * e[1], wz = C[2] + tt * e[2];
  const phi = Math.atan2((wx - targetWidth / 2) / R, (R - wz) / R);
  const px = (phi / arcAngle + cal.phaseU) * targetWidth;
  // back to keyframe coordinates
  return [px * keyframeScale, wy * keyframeScale];
};

export {computeCylindricalPose, findInlierMatches, unprojectToCylinder, projectPoint, buildCorrespondences};
