// GRAVITY-CONSTRAINED POSE
//
// A bottle stands upright, and the phone's motion sensors say where "up" is in
// the camera frame. So the label's up axis in camera space is KNOWN, and only 4
// degrees of freedom remain: the rotation about the bottle axis plus the 3D
// translation. That removes the planar tilt/depth ambiguity that let the
// homography-seeded bootstrap return poses tilted 35-50 deg with 45% depth
// error (a gravity angle of 15-26 deg reported for a bottle that was standing
// straight).
//
// Conventions (same as estimate.js): camera x right, y down, z forward;
// marker x right, y DOWN the label, z into the bottle. The label's up axis in
// marker space is (0,-1,0), so in camera space it is -R[:,1]. `g` is world up
// expressed in this camera frame (unit vector); the constraint is R[:,1] = -g.

const HUBER_PX = 3;

export const gravityAngleDeg = (mv, g) => {
  const ux = -mv[0][1], uy = -mv[1][1], uz = -mv[2][1];
  const n = Math.hypot(ux, uy, uz) || 1;
  const c = (ux * g[0] + uy * g[1] + uz * g[2]) / n;
  return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
};

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const n = Math.hypot(a[0], a[1], a[2]); return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : null; };

// Closest rotation to mv's whose y column is -g, keeping mv's translation.
// Rotating the frame about the label centre (not the marker origin) would move
// the label on screen; the refinement below re-solves translation anyway.
export const snapUpright = (mv, g) => {
  const y = [-g[0], -g[1], -g[2]];
  const x0 = [mv[0][0], mv[1][0], mv[2][0]];
  const d = x0[0] * y[0] + x0[1] * y[1] + x0[2] * y[2];
  let x = norm([x0[0] - d * y[0], x0[1] - d * y[1], x0[2] - d * y[2]]);
  if (!x) {
    // x column parallel to gravity: the pose is lying on its side. Use z.
    const z0 = [mv[0][2], mv[1][2], mv[2][2]];
    const dz = z0[0] * y[0] + z0[1] * y[1] + z0[2] * y[2];
    const z = norm([z0[0] - dz * y[0], z0[1] - dz * y[1], z0[2] - dz * y[2]]);
    if (!z) return null;
    x = cross(y, z);
  }
  const z = cross(x, y);
  return [
    [x[0], y[0], z[0], mv[0][3]],
    [x[1], y[1], z[1], mv[1][3]],
    [x[2], y[2], z[2], mv[2][3]],
  ];
};

// Rotate the rotation part of M about camera-space unit axis a by theta.
const rotateAbout = (M, a, theta) => {
  const c = Math.cos(theta), s = Math.sin(theta), t = 1 - c;
  const [x, y, z] = a;
  const Q = [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
  ];
  const out = [[0, 0, 0, M[0][3]], [0, 0, 0, M[1][3]], [0, 0, 0, M[2][3]]];
  for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) {
    out[r][k] = Q[r][0] * M[0][k] + Q[r][1] * M[1][k] + Q[r][2] * M[2][k];
  }
  return out;
};

const project = (M, p, K) => {
  const pz = p.z || 0;
  const X = M[0][0] * p.x + M[0][1] * p.y + M[0][2] * pz + M[0][3];
  const Y = M[1][0] * p.x + M[1][1] * p.y + M[1][2] * pz + M[1][3];
  const Z = M[2][0] * p.x + M[2][1] * p.y + M[2][2] * pz + M[2][3];
  if (!(Z > 1e-9)) return null;
  return [K[0][0] * X / Z + K[0][2], K[1][1] * Y / Z + K[1][2]];
};

const residuals = (M, worldCoords, screenCoords, K) => {
  const r = new Array(worldCoords.length * 2);
  for (let i = 0; i < worldCoords.length; i++) {
    const q = project(M, worldCoords[i], K);
    if (!q) return null;
    r[2 * i] = q[0] - screenCoords[i].x;
    r[2 * i + 1] = q[1] - screenCoords[i].y;
  }
  return r;
};

// Keep the camera-space position of marker point `piv` where it was while
// the rotation changes: t' = c - R' piv, with c = R piv + t.
const keepPivot = (Mold, Mnew, piv) => {
  for (let r = 0; r < 3; r++) {
    const c = Mold[r][0] * piv[0] + Mold[r][1] * piv[1] + Mold[r][2] * piv[2] + Mold[r][3];
    Mnew[r][3] = c - (Mnew[r][0] * piv[0] + Mnew[r][1] * piv[1] + Mnew[r][2] * piv[2]);
  }
  return Mnew;
};

// Parameters: yaw about the gravity axis through the pivot, then a
// camera-space translation.
const apply = (M0, axis, p, piv) => {
  const M = keepPivot(M0, rotateAbout(M0, axis, p[0]), piv);
  M[0][3] += p[1];
  M[1][3] += p[2];
  M[2][3] += p[3];
  return M;
};

const centroid = (worldCoords) => {
  let x = 0, y = 0, z = 0;
  for (const p of worldCoords) { x += p.x; y += p.y; z += p.z || 0; }
  const n = worldCoords.length || 1;
  return [x / n, y / n, z / n];
};

const solve4 = (A, b) => {
  // Gaussian elimination with partial pivoting on a 4x4 system.
  const n = 4, m = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-12) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
};

// 4-DOF robust Gauss-Newton: yaw about the gravity axis + translation.
// Starts from snapUpright(initial). Returns a pose whose y column is exactly -g.
export const refineUpright = ({initialModelViewTransform, worldCoords, screenCoords, projectionTransform, g, iterations = 12}) => {
  if (!g || worldCoords.length < 4) return null;
  const piv = centroid(worldCoords);
  let M = snapUpright(initialModelViewTransform, g);
  if (!M) return null;
  M = keepPivot(initialModelViewTransform, M, piv);
  const axis = [-g[0], -g[1], -g[2]];
  const K = projectionTransform;
  const depth = Math.abs(M[2][3]) || 1;
  const steps = [1e-4, depth * 1e-5, depth * 1e-5, depth * 1e-5];
  let r = residuals(M, worldCoords, screenCoords, K);
  if (!r) return null;
  let lambda = 1e-3;
  const cost = (res) => {
    let s = 0;
    for (let i = 0; i < res.length; i += 2) {
      const e = Math.hypot(res[i], res[i + 1]);
      s += e <= HUBER_PX ? 0.5 * e * e : HUBER_PX * (e - 0.5 * HUBER_PX);
    }
    return s;
  };
  let c0 = cost(r);
  for (let it = 0; it < iterations; it++) {
    // numeric Jacobian, 4 columns
    const J = [];
    for (let k = 0; k < 4; k++) {
      const p = [0, 0, 0, 0]; p[k] = steps[k];
      const rk = residuals(apply(M, axis, p, piv), worldCoords, screenCoords, K);
      if (!rk) return null;
      J.push(rk.map((v, i) => (v - r[i]) / steps[k]));
    }
    // IRLS Huber weights per point
    const w = new Array(r.length);
    for (let i = 0; i < r.length; i += 2) {
      const e = Math.hypot(r[i], r[i + 1]);
      w[i] = w[i + 1] = e <= HUBER_PX ? 1 : HUBER_PX / e;
    }
    const H = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    const gvec = [0, 0, 0, 0];
    for (let i = 0; i < r.length; i++) {
      for (let a = 0; a < 4; a++) {
        gvec[a] += w[i] * J[a][i] * r[i];
        for (let b = a; b < 4; b++) H[a][b] += w[i] * J[a][i] * J[b][i];
      }
    }
    for (let a = 0; a < 4; a++) for (let b = 0; b < a; b++) H[a][b] = H[b][a];
    let improved = false;
    for (let tries = 0; tries < 6 && !improved; tries++) {
      const Hd = H.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) + 1e-9 : v)));
      const d = solve4(Hd, gvec.map((v) => -v));
      if (!d || d.some((v) => !isFinite(v))) { lambda *= 10; continue; }
      const Mn = apply(M, axis, d, piv);
      const rn = residuals(Mn, worldCoords, screenCoords, K);
      if (!rn) { lambda *= 10; continue; }
      const cn = cost(rn);
      if (cn < c0) {
        M = Mn; r = rn; improved = c0 - cn > 1e-6 * c0 ? true : 'done';
        c0 = cn; lambda = Math.max(1e-7, lambda / 10);
      } else {
        lambda *= 10;
      }
    }
    if (!improved || improved === 'done') break;
  }
  return M;
};
