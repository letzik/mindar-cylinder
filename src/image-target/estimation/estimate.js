import {Matrix, SVD, inverse} from 'ml-matrix';
import {solveHomography} from '../utils/homography.js';
import {refineEstimate} from './refine-estimate.js';
import {refineUpright, gravityAngleDeg} from './gravity.js';

/**
 * Pose bootstrap for CURVED targets.
 *
 * Upstream MindAR v1.2.5 behaviour is kept for planar targets (see _isPlanar).
 *
 * WHY: upstream estimates the initial pose by fitting a HOMOGRAPHY and
 * decomposing it. A homography is only a valid model for a PLANE. On a label
 * wrapped around a bottle the world points are genuinely 3D, so the planar
 * bootstrap produced a wrong initial pose that the refinement could not rescue
 * -- this was the single biggest tracking fix (0deg went from failing outright
 * to a median of ~20 tracked points).
 *
 * The planar path is kept and still used for genuinely flat targets, chosen
 * automatically by _isPlanar, so ordinary MindAR targets behave exactly as
 * before.
 */

const PLANARITY_RATIO_THRESH = 1e-3;  // sigma3/sigma1 below this => treat as flat
const MIN_PNP_POINTS = 6;             // DLT needs 6 correspondences
const PNP_RANSAC_ITERS = 48;          // cutting this to 24 let a 0.70rad wrong pose through
const PNP_INLIER_PX = 6;              // reprojection error to count as an inlier
const PNP_MIN_INLIERS = 6;
const PNP_MAX_MEDIAN_ERR_PX = 6;      // final sanity gate on the refit
const PNP_MIN_INLIER_FRAC = 0.55;     // reject poses supported by too few points

// Exposed so the detection stage can run the same solver with its own,
// outlier-tolerant gates.
const estimatePnP = (args) => _estimatePnP(args);

const estimate = ({screenCoords, worldCoords, projectionTransform, gravity = null}) => {
  // Curved target: PnP or NOTHING. This used to fall through to the planar
  // homography whenever PnP's gates rejected the match -- i.e. exactly when the
  // correspondences were weakest, it handed back a pose from the model already
  // known to be wrong for a wrapped label, and that pose was accepted as a
  // detection. No pose is always better than a wrong one: the next frame
  // simply tries again.
  //
  // Measured on synthetic renders with ground truth: the DLT-PnP
  // bootstrap alone returned NULL on most correct detections. A label patch
  // spans a small arc, so its 3D points are NEARLY coplanar, and a 6-point DLT
  // (which needs non-coplanar points) is ill-conditioned there: RANSAC rarely
  // finds a consistent solve, and the gates below reject it. Measured on a
  // frontal 250 mm view: 49 verified matches, DLT NULL in 2 of 3 runs; at 20 deg
  // elevation NULL every time -- the matcher found the label, the pose step
  // threw it away.
  // So also try a SEEDED solve: the planar homography pose is only a starting
  // point, then the tracker's own 3D refine (refineEstimate, cylinder points,
  // reprojection-gated) moves it onto the curved surface. This is NOT the old
  // planar fallback criticised above: the raw homography pose is never
  // returned, only a 3D-refined one that passes the same median/inlier gates
  // as PnP. The better of the two (lower median reprojection error) wins.
  if (!_isPlanar(worldCoords)) {
    if (worldCoords.length < MIN_PNP_POINTS) return null;
    const pnp = _estimatePnP({screenCoords, worldCoords, projectionTransform});
    const seeded = _estimateSeeded({screenCoords, worldCoords, projectionTransform});
    if (gravity) return _estimateWithGravity({screenCoords, worldCoords, projectionTransform, gravity, pnp, seeded});
    if (!pnp) return seeded;
    if (!seeded) return pnp;
    const mp = _medianReprojErr(pnp, worldCoords, screenCoords, projectionTransform);
    const ms = _medianReprojErr(seeded, worldCoords, screenCoords, projectionTransform);
    return ms < mp ? seeded : pnp;
  }
  return _estimatePlanar({screenCoords, worldCoords, projectionTransform});
};

// Degenerate-case guard: if the points really do lie on a plane, the DLT system
// is rank-deficient and PnP is unstable -- use the homography path instead.
const _isPlanar = (worldCoords) => {
  if (worldCoords.length < 4) return true;
  let mx = 0, my = 0, mz = 0;
  for (const p of worldCoords) { mx += p.x; my += p.y; mz += (p.z || 0); }
  const n = worldCoords.length;
  mx /= n; my /= n; mz /= n;
  const centred = worldCoords.map((p) => [p.x - mx, p.y - my, (p.z || 0) - mz]);
  try {
    const d = new SVD(new Matrix(centred), {autoTranspose: true}).diagonal;
    if (!d || d.length < 3 || d[0] === 0) return true;
    return d[2] / d[0] < PLANARITY_RATIO_THRESH;
  } catch (e) {
    return true;
  }
};

const _estimatePnP = ({screenCoords, worldCoords, projectionTransform, opts}) => {
  // Gates are configurable because the two callers see very different data.
  // TRACKING bootstrap: correspondences are already clean, so demanding 55%
  // inliers is a useful sanity gate. DETECTION: the match set is dominated by
  // outliers by design -- that is what RANSAC is for -- and the same gate
  // rejects every candidate, which is exactly how the first cylinder verifier failed.
  // Zero explicitly selects a direct fit to ALL supplied seed inliers.
  const ITERS = opts?.ransacIters ?? PNP_RANSAC_ITERS;
  const INLIER_PX = (opts && opts.inlierPx) || PNP_INLIER_PX;
  const MIN_INLIERS = (opts && opts.minInliers) || PNP_MIN_INLIERS;
  const MIN_FRAC = (opts && opts.minInlierFrac !== undefined) ? opts.minInlierFrac : PNP_MIN_INLIER_FRAC;
  const MAX_MED = (opts && opts.maxMedianErrPx) || PNP_MAX_MEDIAN_ERR_PX;
  const fx = projectionTransform[0][0];
  const fy = projectionTransform[1][1];
  const cx = projectionTransform[0][2];
  const cy = projectionTransform[1][2];
  if (!fx || !fy) return null;
  const n = worldCoords.length;

  // Hartley normalisation -- without it the DLT is badly conditioned because
  // world coords are in target pixels (order 1e3) and image coords are not.
  let mx = 0, my = 0, mz = 0;
  for (const p of worldCoords) { mx += p.x; my += p.y; mz += (p.z || 0); }
  mx /= n; my /= n; mz /= n;
  let acc = 0;
  for (const p of worldCoords) {
    const dx = p.x - mx, dy = p.y - my, dz = (p.z || 0) - mz;
    acc += Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  const meanDist = acc / n;
  if (!(meanDist > 0)) return null;
  const s = meanDist / Math.sqrt(3);
  const norm = {mx, my, mz, s};
  const Xn = worldCoords.map((p) => ({
    x: (p.x - mx) / s, y: (p.y - my) / s, z: ((p.z || 0) - mz) / s,
  }));
  const xn = screenCoords.map((p) => ({u: (p.x - cx) / fx, v: (p.y - cy) / fy}));

  const reprojErrors = (M) => {
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = worldCoords[i], pz = p.z || 0;
      const X = M[0][0] * p.x + M[0][1] * p.y + M[0][2] * pz + M[0][3];
      const Y = M[1][0] * p.x + M[1][1] * p.y + M[1][2] * pz + M[1][3];
      const Z = M[2][0] * p.x + M[2][1] * p.y + M[2][2] * pz + M[2][3];
      if (!(Z > 1e-9)) { out[i] = Infinity; continue; }   // behind the camera
      const ex = fx * X / Z + cx - screenCoords[i].x;
      const ey = fy * Y / Z + cy - screenCoords[i].y;
      out[i] = Math.sqrt(ex * ex + ey * ey);
    }
    return out;
  };

  const solveDLT = (idx) => {
    const A = [];
    for (const i of idx) {
      const {x, y, z} = Xn[i];
      const {u, v} = xn[i];
      A.push([-x, -y, -z, -1, 0, 0, 0, 0, u * x, u * y, u * z, u]);
      A.push([0, 0, 0, 0, -x, -y, -z, -1, v * x, v * y, v * z, v]);
    }
    let p;
    try {
      p = new SVD(new Matrix(A), {autoTranspose: true}).rightSingularVectors.getColumn(11);
    } catch (e) { return null; }
    if (!p || p.length !== 12) return null;
    // Sign is undetermined by the SVD; pick whichever puts more points in front.
    let best = null, bestCount = -1;
    for (const sign of [1, -1]) {
      const M = _denormalise(p.map((v) => v * sign), norm);
      if (!M) continue;
      let count = 0;
      for (const q of worldCoords) {
        if (M[2][0] * q.x + M[2][1] * q.y + M[2][2] * (q.z || 0) + M[2][3] > 0) count++;
      }
      if (count > bestCount) { bestCount = count; best = M; }
    }
    return bestCount >= worldCoords.length / 2 ? best : null;
  };

  const all = [];
  for (let i = 0; i < n; i++) all.push(i);

  let inliers = null;
  if (ITERS === 0 || n <= MIN_PNP_POINTS) {
    const M = solveDLT(all);
    if (!M) return null;
    inliers = reprojErrors(M).map((e, i) => (e <= INLIER_PX ? i : -1)).filter((i) => i >= 0);
    if (inliers.length < Math.min(n, MIN_INLIERS)) return null;
  } else {
    let bestCount = -1;
    for (let iter = 0; iter < ITERS; iter++) {
      const sample = [];
      while (sample.length < MIN_PNP_POINTS) {
        const r = Math.random() * n | 0;
        if (sample.indexOf(r) === -1) sample.push(r);
      }
      const M = solveDLT(sample);
      if (!M) continue;
      const errs = reprojErrors(M);
      const cons = [];
      for (let i = 0; i < n; i++) if (errs[i] <= INLIER_PX) cons.push(i);
      if (cons.length > bestCount) { bestCount = cons.length; inliers = cons; }
      if (bestCount >= n * 0.8) break;
    }
    if (!inliers || inliers.length < MIN_INLIERS) return null;
  }
  // Consensus gate: a pose supported by a minority of points is not trustworthy.
  if (n > MIN_PNP_POINTS && inliers.length < n * MIN_FRAC) return null;

  const refined = solveDLT(inliers) || solveDLT(all);
  if (!refined) return null;
  const errs = reprojErrors(refined).filter((e) => isFinite(e)).sort((a, b) => a - b);
  if (!errs.length) return null;
  if (!(errs[Math.floor(errs.length / 2)] <= MAX_MED)) return null;
  return refined;
};

// Undo Hartley normalisation and force the rotation block to be orthonormal
// (nearest rotation via SVD), guarding against a reflection.
const _denormalise = (p, {mx, my, mz, s}) => {
  const Rm = new Matrix([[p[0], p[1], p[2]], [p[4], p[5], p[6]], [p[8], p[9], p[10]]]);
  const t = [p[3], p[7], p[11]];
  let R, scale;
  try {
    const svd = new SVD(Rm);
    const d = svd.diagonal;
    scale = (d[0] + d[1] + d[2]) / 3;
    if (!(scale > 1e-12)) return null;
    let Rr = svd.leftSingularVectors.mmul(svd.rightSingularVectors.transpose());
    if (_det3(Rr) < 0) {
      const V = svd.rightSingularVectors.clone();
      V.mulColumn(2, -1);
      Rr = svd.leftSingularVectors.mmul(V.transpose());
    }
    R = Rr.to2DArray();
  } catch (e) { return null; }
  const tn = [t[0] / scale, t[1] / scale, t[2] / scale];
  const tt = [
    s * tn[0] - (R[0][0] * mx + R[0][1] * my + R[0][2] * mz),
    s * tn[1] - (R[1][0] * mx + R[1][1] * my + R[1][2] * mz),
    s * tn[2] - (R[2][0] * mx + R[2][1] * my + R[2][2] * mz),
  ];
  return [
    [R[0][0], R[0][1], R[0][2], tt[0]],
    [R[1][0], R[1][1], R[1][2], tt[1]],
    [R[2][0], R[2][1], R[2][2], tt[2]],
  ];
};

const _det3 = (m) => {
  const e = m.to2DArray ? m.to2DArray() : m;
  return e[0][0] * (e[1][1] * e[2][2] - e[1][2] * e[2][1])
       - e[0][1] * (e[1][0] * e[2][2] - e[1][2] * e[2][0])
       + e[0][2] * (e[1][0] * e[2][1] - e[1][1] * e[2][0]);
};

const _reprojErrs = (M, worldCoords, screenCoords, K) => {
  const fx = K[0][0], fy = K[1][1], cx = K[0][2], cy = K[1][2];
  return worldCoords.map((p, i) => {
    const pz = p.z || 0;
    const X = M[0][0] * p.x + M[0][1] * p.y + M[0][2] * pz + M[0][3];
    const Y = M[1][0] * p.x + M[1][1] * p.y + M[1][2] * pz + M[1][3];
    const Z = M[2][0] * p.x + M[2][1] * p.y + M[2][2] * pz + M[2][3];
    if (!(Z > 1e-9)) return Infinity;
    return Math.hypot(fx * X / Z + cx - screenCoords[i].x, fy * Y / Z + cy - screenCoords[i].y);
  });
};

const _medianReprojErr = (M, worldCoords, screenCoords, K) => {
  const e = _reprojErrs(M, worldCoords, screenCoords, K).sort((a, b) => a - b);
  return e[Math.floor(e.length / 2)];
};

// Homography seed + 3D refine, held to the same gates as _estimatePnP.
const _estimateSeeded = ({screenCoords, worldCoords, projectionTransform}) => {
  let init;
  try { init = _estimatePlanar({screenCoords, worldCoords, projectionTransform}); } catch (e) { return null; }
  if (!init || init.some((r) => r.some((v) => !isFinite(v)))) return null;
  let mv;
  try {
    mv = refineEstimate({initialModelViewTransform: init, projectionTransform, worldCoords, screenCoords, tiltDeg: null});
  } catch (e) { return null; }
  if (!mv || mv.some((r) => r.some((v) => !isFinite(v)))) return null;
  const errs = _reprojErrs(mv, worldCoords, screenCoords, projectionTransform);
  const n = errs.length;
  const inl = errs.filter((e) => e <= PNP_INLIER_PX).length;
  if (inl < PNP_MIN_INLIERS || inl < n * PNP_MIN_INLIER_FRAC) return null;
  if (!(errs.slice().sort((a, b) => a - b)[Math.floor(n / 2)] <= PNP_MAX_MEDIAN_ERR_PX)) return null;
  return mv;
};

const _passesGates = (mv, worldCoords, screenCoords, K) => {
  if (!mv || mv.some((r) => r.some((v) => !isFinite(v)))) return false;
  const errs = _reprojErrs(mv, worldCoords, screenCoords, K);
  const n = errs.length;
  const inl = errs.filter((e) => e <= PNP_INLIER_PX).length;
  if (inl < PNP_MIN_INLIERS || inl < n * PNP_MIN_INLIER_FRAC) return false;
  return errs.slice().sort((a, b) => a - b)[Math.floor(n / 2)] <= PNP_MAX_MEDIAN_ERR_PX;
};

// On device the seeded solve above also returns poses whose TILT is wrong by
// 35-50 deg (and depth by up to 45%) while the label still reprojects within
// the gates -- the planar ambiguity. A 2D overlay metric cannot see it; a 3D
// pose check against ground truth and the device's gravity angle can. With
// gravity known the tilt is not a free parameter: every candidate
// (PnP, seeded, and the raw homography pose as a third seed) is re-solved with
// the bottle axis locked to vertical (gravity.js), and the best gated one wins.
// An unconstrained pose is only used when no upright one fits (a bottle held
// tilted in the hand) and then only if it is within GRAV_FALLBACK_DEG.
const GRAV_FALLBACK_DEG = 15;
const _estimateWithGravity = ({screenCoords, worldCoords, projectionTransform, gravity, pnp, seeded}) => {
  const seeds = [];
  if (pnp) seeds.push(pnp);
  if (seeded) seeds.push(seeded);
  try {
    const raw = _estimatePlanar({screenCoords, worldCoords, projectionTransform});
    if (raw && !raw.some((r) => r.some((v) => !isFinite(v)))) seeds.push(raw);
  } catch (e) { /* no homography seed */ }
  let best = null, bestErr = Infinity;
  for (const s of seeds) {
    let u = null;
    try { u = refineUpright({initialModelViewTransform: s, worldCoords, screenCoords, projectionTransform, g: gravity}); } catch (e) { u = null; }
    if (!_passesGates(u, worldCoords, screenCoords, projectionTransform)) continue;
    const e = _medianReprojErr(u, worldCoords, screenCoords, projectionTransform);
    if (e < bestErr) { best = u; bestErr = e; }
  }
  if (best) return best;
  for (const c of [seeded, pnp]) {
    if (c && gravityAngleDeg(c, gravity) <= GRAV_FALLBACK_DEG) return c;
  }
  return null;
};

// ---- upstream planar path, unchanged ----
const _estimatePlanar = ({screenCoords, worldCoords, projectionTransform}) => {
  const Harray = solveHomography(worldCoords.map((p) => [p.x, p.y]), screenCoords.map((p) => [p.x, p.y]));
  const H = new Matrix([
    [Harray[0], Harray[1], Harray[2]],
    [Harray[3], Harray[4], Harray[5]],
    [Harray[6], Harray[7], Harray[8]],
  ]);
  const K = new Matrix(projectionTransform);
  const KInv = inverse(K);
  const KInvH = KInv.mmul(H).to1DArray();
  const norm1 = Math.sqrt(KInvH[0] * KInvH[0] + KInvH[3] * KInvH[3] + KInvH[6] * KInvH[6]);
  const norm2 = Math.sqrt(KInvH[1] * KInvH[1] + KInvH[4] * KInvH[4] + KInvH[7] * KInvH[7]);
  const tnorm = (norm1 + norm2) / 2;
  const rotate = [];
  rotate[0] = KInvH[0] / norm1; rotate[3] = KInvH[3] / norm1; rotate[6] = KInvH[6] / norm1;
  rotate[1] = KInvH[1] / norm2; rotate[4] = KInvH[4] / norm2; rotate[7] = KInvH[7] / norm2;
  rotate[2] = rotate[3] * rotate[7] - rotate[6] * rotate[4];
  rotate[5] = rotate[6] * rotate[1] - rotate[0] * rotate[7];
  rotate[8] = rotate[0] * rotate[4] - rotate[1] * rotate[3];
  const norm3 = Math.sqrt(rotate[2] * rotate[2] + rotate[5] * rotate[5] + rotate[8] * rotate[8]);
  rotate[2] /= norm3; rotate[5] /= norm3; rotate[8] /= norm3;
  const tran = [KInvH[2] / tnorm, KInvH[5] / tnorm, KInvH[8] / tnorm];
  return [
    [rotate[0], rotate[1], rotate[2], tran[0]],
    [rotate[3], rotate[4], rotate[5], tran[1]],
    [rotate[6], rotate[7], rotate[8], tran[2]],
  ];
};

export {estimate, estimatePnP, _medianReprojErr as medianReprojErr};
