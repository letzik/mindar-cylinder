import {memory,nextFrame} from '@tensorflow/tfjs';

const tf = {memory,nextFrame};
import ControllerWorker  from "./controller.worker.js?worker&inline";
import {Tracker} from './tracker/tracker.js';
import {CropDetector} from './detector/crop-detector.js';
import {Compiler} from './compiler.js';
import {InputLoader} from './input-loader.js';
import {OneEuroFilter} from '../libs/one-euro-filter.js';
import {getCylinderCalibration} from './utils/cylindrical.js';

const DEFAULT_FILTER_CUTOFF = 0.001; // 1Hz. time period in milliseconds
const DEFAULT_FILTER_BETA = 1000;
const DEFAULT_WARMUP_TOLERANCE = 5;
const DEFAULT_MISS_TOLERANCE = 5;
// Fraction of its own depth the pose translation may move between frames and
// still count as "settled". 0.05 was measured too tight for a curved target.
const DEFAULT_WARMUP_JITTER = 0.12;
// How long, in frames, to keep trying to re-track from the last known pose
// after a loss before falling back to full detection. A lost track is usually
// a motion-blur blip, not the target leaving the scene -- the bottle is still
// roughly where it was, so re-tracking costs a fraction of a detection pass
// and recovers in one frame instead of seconds.
// Raised from 45 to 90 (~2.2s) because the anchor dropped whenever the camera
// moved further away from the bottle. This only extends how long we keep
// TRYING from a known pose; it does not lower any quality bar, which is the
// distinction that matters -- loosening an acceptance threshold here made
// tracking measurably worse when it was tried.
const RECOVERY_FRAMES = 90;
// How many search frames keep aiming at the last known on-screen position.
// ~2s at 40fps: long enough to cover re-aiming after a fumble, short enough
// that a genuinely moved target is not chased into the wrong corner forever.
const HINT_FRAMES = 80;
// A refit may not move the pose more than this fraction of its own depth in a
// SINGLE frame. At 40fps a real bottle on a table cannot do that, so a jump
// this large is an ill-conditioned solve, not motion.
//
// Why this matters under tilt: past ~35 deg only a narrow central band of the
// label still matches, so the surviving points are few and tightly clustered,
// and a PnP refit from a clustered set is rank-deficient. Measured on device as
// SIM reaching 0.74 for one or two frames after each detection and then
// collapsing -- the refit was throwing the pose away immediately, detection
// re-fired, and the cycle repeated as a visible flicker.
const MAX_POSE_JUMP_PER_FRAME = 0.15;
// A normal track continues on 4 good points, which is fine when the pose is
// already established and merely being refined. It is far too weak to ACCEPT a
// pose from nothing: 4 spurious matches out of ~68 are easy to find on
// background texture, and each one produces a confident-looking garbage pose.
// Measured: 10 was too strict -- every recovery attempt failed it silently and
// the one-second re-acquisition regressed to seconds again. The continuity gate
// below is the real filter (it uses actual prior knowledge of where the target
// was); this floor only needs to exclude the degenerate 4-point solve.
const RECOVERY_MIN_POINTS = 6;
// A recovery is by definition "the target is roughly where it was", so a
// recovered pose that has jumped more than this fraction of its own depth is
// not a recovery -- it is a false positive wearing one. Loose enough to allow
// a genuine fast sweep, tight enough to reject a teleport.
const RECOVERY_MAX_JUMP = 0.35;
// ROTATION counterparts of the translation gates above.
// Every gate used to compare TRANSLATION only, so a solve that turned the
// bottle 90 deg while leaving it in the same place passed all of them (content
// shown horizontal, then vertical a second later). The label is highly
// self-similar and ORB matching is rotation-invariant, so a wrong-rotation
// solve is a real, not a theoretical, outcome.
// Per frame: a hand turning a phone at 800 deg/s is still under 20 deg a frame.
const MAX_ROT_JUMP_PER_FRAME_DEG = 25;
// Across a recovery gap (and for a detection that claims to be the same pose).
const RECOVERY_MAX_ROT_DEG = 45;
// Warm-up stability: rotation must settle as well as translation.
const WARMUP_ROT_JITTER_DEG = 8;
// Rotation smoothing responsiveness. Same One Euro scheme as translation, but
// in quaternion-component units per ms: 90 deg/s is ~0.0008/ms, so a beta of 2
// roughly doubles the cut-off during a genuine fast turn and leaves slow drift
// fully smoothed.
const ROT_FILTER_BETA = 2;

// Quaternion [x, y, z, w] of the rotation block of a column-major 4x4
// (element (r, c) is m[c * 4 + r]). Shepperd's method -- stable for all angles.
const _quatFromColumnMajor = (m) => {
  const m00 = m[0], m01 = m[4], m02 = m[8];
  const m10 = m[1], m11 = m[5], m12 = m[9];
  const m20 = m[2], m21 = m[6], m22 = m[10];
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
};

const _columnMajorFromQuat = ([x, y, z, w], [tx, ty, tz]) => {
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    1 - (yy + zz), xy + wz, xz - wy, 0,
    xy - wz, 1 - (xx + zz), yz + wx, 0,
    xz + wy, yz - wx, 1 - (xx + yy), 0,
    tx, ty, tz, 1,
  ];
};

class Controller {
  constructor({inputWidth, inputHeight, onUpdate=null, debugMode=false, maxTrack=1, 
    warmupTolerance=null, missTolerance=null, warmupJitter=null, filterMinCF=null, filterBeta=null}) {

    this.inputWidth = inputWidth;
    this.inputHeight = inputHeight;
    this.maxTrack = maxTrack;
    this.filterMinCF = filterMinCF === null? DEFAULT_FILTER_CUTOFF: filterMinCF;
    this.filterBeta = filterBeta === null? DEFAULT_FILTER_BETA: filterBeta;
    this.warmupTolerance = warmupTolerance === null? DEFAULT_WARMUP_TOLERANCE: warmupTolerance;
    this.missTolerance = missTolerance === null? DEFAULT_MISS_TOLERANCE: missTolerance;
    this.warmupJitter = warmupJitter === null? DEFAULT_WARMUP_JITTER: warmupJitter;
    this.cropDetector = new CropDetector(this.inputWidth, this.inputHeight, debugMode);
    this.inputLoader = new InputLoader(this.inputWidth, this.inputHeight);
    this.markerDimensions = null;
    this.onUpdate = onUpdate;
    this.debugMode = debugMode;
    // Set from outside (controller.tiltHintDeg) each time the device reports a
    // new orientation. Null until a reading arrives, or if the device has no
    // usable sensor -- in which case only the flat keyframes are eligible and
    // behaviour is exactly as before tilt variants existed.
    this.tiltHintDeg = null;
    // World up in the A-Frame (display) camera frame, {x,y,z,t}, set by the
    // gyro-hold component (or page code) with each orientation reading (t =
    // performance.now()). Lets the worker lock the bottle axis to vertical
    // (estimation/gravity.js). Null or stale (>500 ms) = unconstrained pose.
    this.gravityUp = null;
    // Detection attempt counters for debug overlays (window.__mindarDet).
    this.det = {try: 0, nomatch: 0, nopose: 0, grav: 0, ok: 0, last: 0, max: 0};
    // Optional plausibility check on a candidate pose, set from outside (see
    // the gyro-hold component, which rejects poses whose bottle axis disagrees with
    // gravity). Receives the DISPLAY matrix (the same 16-element column-major
    // array that updateMatrix would emit) and returns false to reject it.
    // null = accept everything, i.e. behaviour without a gyroscope.
    this.poseValidator = null;
    this.processingVideo = false;
    this.interestedTargetIndex = -1;
    this.trackingStates = [];

    const near = 10;
    const far = 100000;
    const fovy = 45.0 * Math.PI / 180; // 45 in radian. field of view vertical
    const f = (this.inputHeight/2) / Math.tan(fovy/2);
    //     [fx  s cx]
    // K = [ 0 fx cy]
    //     [ 0  0  1]
    this.projectionTransform = [
      [f, 0, this.inputWidth / 2],
      [0, f, this.inputHeight / 2],
      [0, 0, 1]
    ];

    this.projectionMatrix = this._glProjectionMatrix({
      projectionTransform: this.projectionTransform,
      width: this.inputWidth,
      height: this.inputHeight,
      near: near,
      far: far,
    });

    this.worker = new ControllerWorker()//new Worker(new URL('./controller.worker.js', import.meta.url));
    this.workerMatchDone = null;
    this.workerTrackDone = null;
    this.worker.onmessage = (e) => {
      if (e.data.type === 'matchDone' && this.workerMatchDone !== null) {
        this.workerMatchDone(e.data);
      }
      if (e.data.type === 'trackUpdateDone' && this.workerTrackDone !== null) {
        this.workerTrackDone(e.data);
      }
    }
  }

  showTFStats() {
    console.log(tf.memory().numTensors);
    console.table(tf.memory());
  }

  addImageTargets(fileURL) {
    return new Promise(async (resolve, reject) => {
      const content = await fetch(fileURL);
      const buffer = await content.arrayBuffer();
      const result = this.addImageTargetsFromBuffer(buffer);
      resolve(result);
    });
  }

  addImageTargetsFromBuffer(buffer) {
    const compiler = new Compiler();
    const dataList = compiler.importData(buffer);

    const trackingDataList = [];
    const matchingDataList = [];
    const imageListList = [];
    const dimensions = [];
    for (let i = 0; i < dataList.length; i++) {
      matchingDataList.push(dataList[i].matchingData);
      trackingDataList.push(dataList[i].trackingData);
      dimensions.push([dataList[i].targetImage.width, dataList[i].targetImage.height]);
    }

    this.tracker = new Tracker(dimensions, trackingDataList, this.projectionTransform, this.inputWidth, this.inputHeight, this.debugMode);

    this.worker.postMessage({
      type: 'setup',
      inputWidth: this.inputWidth,
      inputHeight: this.inputHeight,
      projectionTransform: this.projectionTransform,
      debugMode: this.debugMode,
      matchingDataList,
      // Workers have their own module state: page/URL overrides do not reach
      // the matcher's cylindrical geometry unless explicitly transferred.
      calibration: getCylinderCalibration(),
    });

    this.markerDimensions = dimensions;

    return {dimensions: dimensions, matchingDataList, trackingDataList};
  }

  dispose() {
    this.stopProcessVideo();
    this.worker.postMessage({
      type: "dispose"
    });
  }

  // warm up gpu - build kernels is slow
  dummyRun(input) {
    const inputT = this.inputLoader.loadInput(input);
    this.cropDetector.detect(inputT);
    this.tracker.dummyRun(inputT);
    inputT.dispose();
  }

  getProjectionMatrix() {
    return this.projectionMatrix;
  }

  getRotatedZ90Matrix(m) { // rotate 90 degree along z-axis
    // rotation matrix
    // |  0  -1  0  0 |
    // |  1   0  0  0 |
    // |  0   0  1  0 |
    // |  0   0  0  1 |
    const rotatedMatrix = [
      -m[1], m[0], m[2], m[3],
      -m[5], m[4], m[6], m[7],
      -m[9], m[8], m[10], m[11],
      -m[13], m[12], m[14], m[15]
    ];
    return rotatedMatrix;
  }

  getWorldMatrix(modelViewTransform, targetIndex) {
    return this._glModelViewMatrix(modelViewTransform, targetIndex);
  }

  async _detectAndMatch(inputT, targetIndexes) {
    // Bias the search window to where the target was last seen. Only ~21% of
    // the frame is examined per pass, so after a loss the difference between
    // looking in the right place and cycling blindly is most of the
    // re-acquisition delay. The hint decays: once it is this stale the target
    // has probably moved and an unbiased sweep is the better bet.
    let hint = null;
    if (this.hintFrames > 0) {
      this.hintFrames -= 1;
      hint = this.lastScreenPos;
    }
    const {featurePoints} = this.cropDetector.detectMoving(inputT, hint);
    const {targetIndex: matchedTargetIndex, modelViewTransform, keyframeIndex, cylW, detStage, detMatches} = await this._workerMatch(featurePoints, targetIndexes);
    const det = this.det;
    det.try += 1;
    if (detStage && det[detStage] !== undefined) det[detStage] += 1;
    det.last = detMatches || 0;
    det.max = Math.max(det.max, det.last);
    if (typeof window !== 'undefined') window.__mindarDet = det;
    // CYLINDRICAL FORK: surface which keyframe actually won the match, so the
    // debug HUD can show it. Costs nothing when debugMode is off.
    if (this.debugMode && matchedTargetIndex !== -1 && this.onUpdate) {
      this.onUpdate({type: 'matchDebug', targetIndex: matchedTargetIndex, keyframeIndex, cylW});
    }
    return {targetIndex: matchedTargetIndex, modelViewTransform}
  }
  // Did this pose stay in the neighbourhood of the one it came from? Checks
  // translation (as a fraction of depth) AND, when maxRotDeg is given, the
  // rotation between the two -- see MAX_ROT_JUMP_PER_FRAME_DEG for why.
  _poseIsNear(a, b, maxFrac, maxRotDeg) {
    if (!a || !b) return false;
    const dx = a[0][3] - b[0][3];
    const dy = a[1][3] - b[1][3];
    const dz = a[2][3] - b[2][3];
    const depth = Math.abs(b[2][3]) || 1;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) / depth;
    if (!(isFinite(d) && d < maxFrac)) return false;
    if (maxRotDeg === undefined) return true;
    const r = this._rotDeg(a, b);
    return isFinite(r) && r < maxRotDeg;
  }

  // Angle of the relative rotation Ra^T Rb, in degrees:
  // acos((trace(Ra^T Rb) - 1) / 2), and trace(Ra^T Rb) = sum_ij Ra_ij Rb_ij.
  _rotDeg(a, b) {
    let tr = 0;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) tr += a[r][c] * b[r][c];
    const c = Math.max(-1, Math.min(1, (tr - 1) / 2));
    return Math.acos(c) * 180 / Math.PI;
  }

  // World up in the tracker's camera frame (x right, y down, z forward), or
  // null. gravityUp is in the display frame: undo the optional Z90 rotation of
  // _displayMatrix, then the GL->CV axis flip diag(1,-1,-1).
  _gravityCv() {
    const u = this.gravityUp;
    if (!u || !(performance.now() - (u.t || 0) < 500)) return null;
    let x = u.x, y = u.y;
    const z = u.z;
    if (this._inputRotated) { const a = x; x = y; y = -a; }
    const n = Math.hypot(x, y, z);
    if (!(n > 0)) return null;
    return [x / n, -y / n, -z / n];
  }

  // The matrix exactly as updateMatrix would emit it (pre-filter), for the
  // external plausibility check.
  _displayMatrix(modelViewTransform, targetIndex) {
    const m = this._glModelViewMatrix(modelViewTransform, targetIndex);
    return this._inputRotated ? this.getRotatedZ90Matrix(m) : m;
  }

  // Gravity (or any external) plausibility gate. A throwing validator must not
  // take tracking down with it, so it fails OPEN.
  _plausible(modelViewTransform, targetIndex) {
    if (!modelViewTransform || !this.poseValidator) return true;
    let ok = true;
    try { ok = this.poseValidator(this._displayMatrix(modelViewTransform, targetIndex)) !== false; }
    catch (e) { ok = true; }
    if (!ok) this.gravRejectCount = (this.gravRejectCount || 0) + 1;
    return ok;
  }

  // One warm-up step: counts evidence that the pose is real and settled.
  // Returns true once enough has accumulated. Shared by first acquisition and
  // by the re-warm-up a discontinuous re-detection now has to pass.
  _warmupStep(trackingState) {
    // Only a frame that actually produced a new pose can be evidence of
    // stability. On a failed frame the transform is unchanged, which the
    // check below would read as flawless stability and count towards
    // showing the content -- warming up on a track that is dying.
    trackingState.trackedThisFrame = trackingState.consecutiveTrackFail === 0;
    // CYLINDRICAL FORK: warm up on POSE STABILITY, not merely on N
    // consecutive tracked frames. A curved target can track for several
    // frames while the pose is still swinging wildly, which is what
    // produced the "5-10 random placements over 2 seconds" on lock-on.
    // Translation must move less than warmupJitter of its own depth, and
    // rotation less than WARMUP_ROT_JITTER_DEG.
    const cur = trackingState.currentModelViewTransform;
    const prev = trackingState.warmupPrevTransform;
    let stable = true;
    if (prev && cur) {
      stable = this._poseIsNear(cur, prev, this.warmupJitter, WARMUP_ROT_JITTER_DEG);
    }
    trackingState.warmupPrevTransform = cur;
    if (!trackingState.trackedThisFrame) stable = false;
    // LEAKY, not all-or-nothing. The original hard reset to 0 meant one
    // jittery frame discarded every frame of evidence before it, so on a
    // curved target close up the counter could never reach the threshold:
    // isTracking stayed true (a SIM score kept displaying) while showing
    // never flipped, until a fail streak tripped missTolerance and the
    // whole cycle restarted -- the 3-5s "blinking" re-acquisition.
    // One bad frame now costs one frame of progress, not all of it.
    trackingState.warmupFrames += 1;
    if (stable) trackingState.trackCount += 1;
    else trackingState.trackCount = Math.max(0, trackingState.trackCount - 1);
    // Escape hatch: if we have held a track this long without ever
    // satisfying the stability gate, the pose is jittery but real. A
    // slightly swimming model beats a blinking empty screen.
    if (trackingState.warmupFrames > this.warmupTolerance * 6 &&
        trackingState.trackCount >= Math.ceil(this.warmupTolerance / 2)) {
      trackingState.trackCount = this.warmupTolerance + 1;
    }
    return trackingState.trackCount > this.warmupTolerance;
  }

  _resetWarmup(trackingState) {
    trackingState.warmupFrames = 0;
    trackingState.trackCount = 0;
    trackingState.warmupPrevTransform = null;
  }

  _resetSmoothing(trackingState) {
    trackingState.filter.reset();
    trackingState.rotFilter.reset();
    trackingState.qPrev = null;
  }

  // Smooth a column-major 4x4 rigid transform as TRANSLATION + QUATERNION.
  // Filtering the 16 elements independently (upstream) interpolates between two
  // rotations through matrices that are not rotations, so any pose change was
  // drawn as a squash/tip. Here the rotation is filtered in quaternion space
  // (sign-aligned with the previous output, so the filter never takes the long
  // way round) and renormalised, which always yields a valid rotation.
  _smooth(trackingState, t, m) {
    const q = _quatFromColumnMajor(m);
    const prev = trackingState.qPrev;
    if (prev && (q[0] * prev[0] + q[1] * prev[1] + q[2] * prev[2] + q[3] * prev[3]) < 0) {
      q[0] = -q[0]; q[1] = -q[1]; q[2] = -q[2]; q[3] = -q[3];
    }
    const qf = trackingState.rotFilter.filter(t, q);
    const n = Math.hypot(qf[0], qf[1], qf[2], qf[3]) || 1;
    const qn = [qf[0] / n, qf[1] / n, qf[2] / n, qf[3] / n];
    trackingState.qPrev = qn;
    const tf3 = trackingState.filter.filter(t, [m[12], m[13], m[14]]);
    return _columnMajorFromQuat(qn, tf3);
  }

  // Constant-velocity guess for the next pose. Translation only: rotation
  // extrapolation overshoots badly on the short, sharp movements this exists
  // to survive, and a wrong rotation loses more features than a stale one.
  _extrapolate(cur, prev) {
    if (!cur || !prev) return null;
    const out = [];
    for (let r = 0; r < 3; r++) {
      const v = cur[r][3] - prev[r][3];
      if (!isFinite(v)) return null;
      out.push([cur[r][0], cur[r][1], cur[r][2], cur[r][3] + v]);
    }
    return out;
  }

  async _trackAndUpdate(inputT, lastModelViewTransform, targetIndex, minPoints) {
    // The tracker relaxes its NCC bar with tilt (see simThreshFor); it has no
    // other way to know how the phone is being held.
    this.tracker.tiltDeg = this.tiltHintDeg;
    const {worldCoords, screenCoords, debugExtra} = this.tracker.track(inputT, lastModelViewTransform, targetIndex);
    this.lastTrackPoints = worldCoords.length;

    // Count the thin exit BEFORE emitting, and emit on EVERY frame including
    // the ones that bail. Emitting after the early return meant the frames that
    // incremented this counter were exactly the frames that reported nothing.
    const thin = worldCoords.length < (minPoints || 4);
    if (thin) {
      this.trkThinCount = (this.trkThinCount || 0) + 1;
      this.trkThinMax = Math.max(this.trkThinMax || 0, worldCoords.length);
    }

    if (this.debugMode && this.onUpdate) {
      const _ws = this.trackingStates[targetIndex] || {};
      this.onUpdate({type: 'trackingDebug', targetIndex, debugExtra, numGoodTrack: worldCoords.length,
                     warm: _ws.trackCount, warmNeed: this.warmupTolerance + 1, showing: _ws.showing,
                     rec: _ws.recoveryFrames, recCount: this.recoveryCount || 0,
                     rej: this.rejectCount || 0, poseRej: this.poseRejectCount || 0,
                     gravRej: this.gravRejectCount || 0, rewarm: this.rewarmCount || 0,
                     rewarming: !!_ws.rewarming,
                     refitNull: this.refitNullCount || 0,
                     trkThin: this.trkThinCount || 0, trkThinMax: this.trkThinMax || 0,
                     recTry: this.recTry || 0,
                     recThin: this.recThin || 0, recThinMax: this.recThinMax || 0});
    }

    if (thin) return null;

    // Remember where on screen the target actually was, to aim the search
    // window after a loss (see _detectAndMatch).
    if (screenCoords.length) {
      let sx = 0, sy = 0;
      for (let k = 0; k < screenCoords.length; k++) { sx += screenCoords[k].x; sy += screenCoords[k].y; }
      this.lastScreenPos = {x: sx / screenCoords.length, y: sy / screenCoords.length};
      this.hintFrames = HINT_FRAMES;
    }

    const modelViewTransform = await this._workerTrackUpdate(lastModelViewTransform, {worldCoords, screenCoords});
    // "refit REJECTED" is a distinct failure from "too few points": refineEstimate
    // returns null when its reprojection error never clears the tracking
    // threshold, killing the track without ever producing a bad pose -- which is
    // invisible to the pose-jump guard.
    if (modelViewTransform === null) this.refitNullCount = (this.refitNullCount || 0) + 1;
    return modelViewTransform;
  }

  processVideo(input) {
    if (this.processingVideo) return;

    this.processingVideo = true;

    this.trackingStates = [];
    for (let i = 0; i < this.markerDimensions.length; i++) {
      this.trackingStates.push({
	showing: false,
	isTracking: false,
	warmupFrames: 0,
	lastGoodModelViewTransform: null,
	prevModelViewTransform: null,
	recoveryFrames: 0,
	currentModelViewTransform: null,
	trackCount: 0,
	trackMiss: 0,
	consecutiveTrackFail: 0,   // CYLINDRICAL FORK: drop-out hysteresis
	warmupPrevTransform: null, // CYLINDRICAL FORK: pose-stability warmup
	rewarming: false,          // shown, but a discontinuous re-detection must re-earn display
	// Translation and rotation are smoothed SEPARATELY (see _smooth). The old
	// single filter ran over the raw 4x4 matrix element by element, which
	// blends two rotations into a matrix that is not a rotation at all -- a
	// pose change rendered as the content squashing and tipping over mid-blend.
	filter: new OneEuroFilter({minCutOff: this.filterMinCF, beta: this.filterBeta}),
	rotFilter: new OneEuroFilter({minCutOff: this.filterMinCF, beta: ROT_FILTER_BETA}),
	qPrev: null
      });
      //console.log("filterMinCF", this.filterMinCF, this.filterBeta);
    }

    const startProcessing = async() => {
      while (true) {
	if (!this.processingVideo) break;

	const inputT = this.inputLoader.loadInput(input);
	this._inputRotated = input.width === this.inputHeight && input.height === this.inputWidth;

	const nTracking = this.trackingStates.reduce((acc, s) => {
	  return acc + (!!s.isTracking? 1: 0);
	}, 0);

	// detect and match only if less then maxTrack
	if (nTracking < this.maxTrack) {

	  const matchingIndexes = [];
	  for (let i = 0; i < this.trackingStates.length; i++) {
	    const trackingState = this.trackingStates[i];
	    if (trackingState.isTracking === true) continue;
	    if (this.interestedTargetIndex !== -1 && this.interestedTargetIndex !== i) continue;

	    matchingIndexes.push(i);
	  }

	  // Try to resume from the last known pose before paying for detection.
	  let recovered = false;
	  for (let k = 0; k < matchingIndexes.length; k++) {
	    const ri = matchingIndexes[k];
	    const rs = this.trackingStates[ri];
	    if (rs.recoveryFrames <= 0 || !rs.lastGoodModelViewTransform) continue;
	    rs.recoveryFrames -= 1;
	    this.recTry = (this.recTry || 0) + 1;
	    let mv = await this._trackAndUpdate(inputT, rs.lastGoodModelViewTransform, ri, RECOVERY_MIN_POINTS);
	    if (mv === null) {
	      // Second chance along the motion it was already on: a blur blip
	      // usually happens mid-sweep, so the target is past where it was.
	      const pred = this._extrapolate(rs.lastGoodModelViewTransform, rs.prevModelViewTransform);
	      if (pred) mv = await this._trackAndUpdate(inputT, pred, ri, RECOVERY_MIN_POINTS);
	    }
	    if (mv !== null && !this._poseIsNear(mv, rs.lastGoodModelViewTransform, RECOVERY_MAX_JUMP, RECOVERY_MAX_ROT_DEG)) {
	      mv = null;
	      this.rejectCount = (this.rejectCount || 0) + 1;
	    } else if (mv !== null && !this._plausible(mv, ri)) {
	      mv = null;
	    } else if (mv === null) {
	      // Separate "found too few points" from "found a bad pose" -- they
	      // need opposite fixes, and lumping them together is what hid the
	      // over-strict floor in the first place.
	      this.recThin = (this.recThin || 0) + 1;
	      this.recThinMax = Math.max(this.recThinMax || 0, this.lastTrackPoints || 0);
	    }
	    if (mv !== null) {
	      rs.isTracking = true;
	      rs.currentModelViewTransform = mv;
	      rs.recoveryFrames = 0;
	      rs.consecutiveTrackFail = 0;
	      // Deliberately NOT resetting warmup: it was tracking moments ago,
	      // so making it re-earn warmup would show the same hole we are
	      // trying to close.
	      recovered = true;
	      this.recoveryCount = (this.recoveryCount || 0) + 1;
	      break;
	    }
	  }

	  let {targetIndex: matchedTargetIndex, modelViewTransform} = recovered
	    ? {targetIndex: -1, modelViewTransform: null}
	    : await this._detectAndMatch(inputT, matchingIndexes);
	  // A detection that disagrees with gravity is discarded outright: a bottle
	  // is not lying on its side, so this is a wrong solve, not a new view.
	  if (matchedTargetIndex !== -1 && !this._plausible(modelViewTransform, matchedTargetIndex)) {
	    this.det.grav += 1; this.det.ok -= 1;
	    matchedTargetIndex = -1;
	    modelViewTransform = null;
	  }

	  if (matchedTargetIndex !== -1) {
	    // Fresh acquisition: drop the smoothed scale so the pyramid level is
	    // chosen from THIS pose rather than from wherever the target was when it
	    // was last seen. See resetLevelState() in tracker.js.
	    if (this.tracker && this.tracker.resetLevelState) {
	      this.tracker.resetLevelState(matchedTargetIndex);
	    }
	    const ms = this.trackingStates[matchedTargetIndex];
	    // Still SHOWING (inside the missTolerance window) means this detection
	    // would go straight to the screen with no warm-up at all. That was the
	    // unguarded path: a fresh, possibly wrong, solve displayed immediately.
	    // If it continues the pose already on screen, fine; otherwise it has to
	    // re-earn display while the content stays where it was.
	    if (ms.showing && !this._poseIsNear(modelViewTransform, ms.lastGoodModelViewTransform,
						 RECOVERY_MAX_JUMP, RECOVERY_MAX_ROT_DEG)) {
	      ms.rewarming = true;
	      this.rewarmCount = (this.rewarmCount || 0) + 1;
	    }
	    ms.isTracking = true;
	    this._resetWarmup(ms);
	    ms.currentModelViewTransform = modelViewTransform;
	    // Seed lastGood from the DETECTION pose. It was only set on a
	    // successful track frame before, so a detection whose pose never
	    // tracked left it null -- and the recovery loop then skipped that
	    // target entirely, silently, without incrementing any counter.
	    this.trackingStates[matchedTargetIndex].lastGoodModelViewTransform = modelViewTransform;
	    this.trackingStates[matchedTargetIndex].prevModelViewTransform = null;
	  }
	}

	// tracking update
	for (let i = 0; i < this.trackingStates.length; i++) {
	  const trackingState = this.trackingStates[i];

	  if (trackingState.isTracking) {
	    let modelViewTransform = await this._trackAndUpdate(inputT, trackingState.currentModelViewTransform, i);
	    // Reject an implausible refit rather than adopting it. Keeping the
	    // previous pose costs one frame of staleness; adopting a bad one
	    // destroys the track outright.
	    if (modelViewTransform !== null &&
		!this._poseIsNear(modelViewTransform, trackingState.currentModelViewTransform,
				  MAX_POSE_JUMP_PER_FRAME, MAX_ROT_JUMP_PER_FRAME_DEG)) {
	      this.poseRejectCount = (this.poseRejectCount || 0) + 1;
	      // NULL, not the previous pose. Handing back the old transform counts
	      // the frame as a SUCCESS: the pose then never changes (frozen), the
	      // fail counter never climbs, isTracking never clears, and because
	      // nTracking stays at maxTrack detection never runs -- so it can never
	      // re-acquire either. A rejected refit must fail the frame so
	      // missTolerance can eventually hand back to detection.
	      modelViewTransform = null;
	    } else if (modelViewTransform !== null && !this._plausible(modelViewTransform, i)) {
	      // Same treatment as a pose jump: fail the frame, never adopt it.
	      modelViewTransform = null;
	    }
	    let continueTracking = false;
	    if (modelViewTransform === null) {
	      // CYLINDRICAL FORK: upstream drops tracking on the FIRST failed
	      // frame, which on a curved target causes constant re-acquisition
	      // flailing. Tolerate missTolerance consecutive failures instead.
	      trackingState.consecutiveTrackFail += 1;
	      // Before giving up the frame, retry once along the direction it was
	      // already moving. The ±10px feature search cannot span a fast hand
	      // sweep, so every feature fails at once even though the pose is only
	      // slightly stale -- extrapolating recovers it without paying the
	      // quadratic cost of a wider search window.
	      const pred = this._extrapolate(trackingState.currentModelViewTransform,
					     trackingState.prevModelViewTransform);
	      if (pred) {
		let retry = await this._trackAndUpdate(inputT, pred, i, RECOVERY_MIN_POINTS);
		if (retry !== null && !this._poseIsNear(retry, trackingState.currentModelViewTransform,
							RECOVERY_MAX_JUMP, RECOVERY_MAX_ROT_DEG)) {
		  retry = null;
		  this.rejectCount = (this.rejectCount || 0) + 1;
		} else if (retry !== null && !this._plausible(retry, i)) {
		  retry = null;
		}
		if (retry !== null) {
		  trackingState.consecutiveTrackFail = 0;
		  trackingState.prevModelViewTransform = trackingState.currentModelViewTransform;
		  trackingState.currentModelViewTransform = retry;
		  trackingState.lastGoodModelViewTransform = retry;
		  continueTracking = true;
		}
	      }
	      if (!continueTracking && trackingState.consecutiveTrackFail > this.missTolerance) {
		trackingState.isTracking = false;
		trackingState.consecutiveTrackFail = 0;
		trackingState.recoveryFrames = RECOVERY_FRAMES;
	      }
	    } else {
	      trackingState.consecutiveTrackFail = 0;
	      trackingState.prevModelViewTransform = trackingState.currentModelViewTransform;
	      trackingState.currentModelViewTransform = modelViewTransform;
	      trackingState.lastGoodModelViewTransform = modelViewTransform;
	    }
	  }

	  // if not showing, then show it once it reaches warmup number of frames
	  if (!trackingState.showing) {
	    if (trackingState.isTracking) {
	      trackingState.trackMiss = 0;
	      if (this._warmupStep(trackingState)) {
		trackingState.showing = true;
		trackingState.rewarming = false;
		trackingState.trackingMatrix = null;
		this._resetSmoothing(trackingState);
	      }
	    }
	  } else if (trackingState.rewarming && trackingState.isTracking) {
	    // Shown, but on a discontinuous re-detection: the display stays frozen
	    // on the last good pose (no updateMatrix below) until the new one proves
	    // itself, then snaps to it rather than blending across the gap.
	    if (this._warmupStep(trackingState)) {
	      trackingState.rewarming = false;
	      this._resetSmoothing(trackingState);
	    }
	  }
	  
	  // if showing, then count miss, and hide it when reaches tolerance
	  if (trackingState.showing) {
	    if (!trackingState.isTracking) {
	      trackingState.trackCount = 0;
	      trackingState.trackMiss += 1;

	      if (trackingState.trackMiss > this.missTolerance) {
		trackingState.showing = false;
		trackingState.rewarming = false;
		trackingState.trackingMatrix = null;
		this.onUpdate && this.onUpdate({type: 'updateMatrix', targetIndex: i, worldMatrix: null});
	      }
	    } else {
	      trackingState.trackMiss = 0;
	    }
	  }
	  
	  // if showing, then call onUpdate, with world matrix
	  if (trackingState.showing && !trackingState.rewarming) {
	    const worldMatrix = this._glModelViewMatrix(trackingState.currentModelViewTransform, i);
	    trackingState.trackingMatrix = this._smooth(trackingState, Date.now(), worldMatrix);

	    let clone = [];
	    for (let j = 0; j < trackingState.trackingMatrix.length; j++) {
	      clone[j] = trackingState.trackingMatrix[j];
	    }

      const isInputRotated = input.width === this.inputHeight && input.height === this.inputWidth;
      if (isInputRotated) {
        clone = this.getRotatedZ90Matrix(clone);
      }

	    this.onUpdate && this.onUpdate({type: 'updateMatrix', targetIndex: i, worldMatrix: clone});
	  }
	}

	inputT.dispose();
        this.onUpdate && this.onUpdate({type: 'processDone'});
	await tf.nextFrame();
      }
    }
    startProcessing();
  }

  stopProcessVideo() {
    this.processingVideo = false;
  }

  async detect(input) {
    const inputT = this.inputLoader.loadInput(input);
    const {featurePoints, debugExtra} = await this.cropDetector.detect(inputT);
    inputT.dispose();
    return {featurePoints, debugExtra};
  }

  async match(featurePoints, targetIndex) {
    const {modelViewTransform, debugExtra} = await this._workerMatch(featurePoints, [targetIndex]);
    return {modelViewTransform, debugExtra};
  }

  async track(input, modelViewTransform, targetIndex) {
    const inputT = this.inputLoader.loadInput(input);
    const result = this.tracker.track(inputT, modelViewTransform, targetIndex);
    inputT.dispose();
    return result;
  }

  async trackUpdate(modelViewTransform, trackFeatures) {
    if (trackFeatures.worldCoords.length < 4 ) return null;
    const modelViewTransform2 = await this._workerTrackUpdate(modelViewTransform, trackFeatures);
    return modelViewTransform2;
  }

  _workerMatch(featurePoints, targetIndexes) {
    return new Promise(async (resolve, reject) => {
      this.workerMatchDone = (data) => {
        resolve({targetIndex: data.targetIndex, modelViewTransform: data.modelViewTransform, debugExtra: data.debugExtra,
                 detStage: data.detStage, detMatches: data.detMatches});
      }
      // Camera elevation relative to the (upright) bottle, from gravity. Lets
      // the matcher SELECT the tilt variant that matches how the phone is being
      // held instead of searching every variant. null = no sensor, use the flat
      // full-wrap keyframes only.
      this.worker.postMessage({type: 'match', featurePoints: featurePoints, targetIndexes,
                               tiltHintDeg: this.tiltHintDeg === undefined ? null : this.tiltHintDeg,
                               gravity: this._gravityCv()});
    });
  }

  _workerTrackUpdate(modelViewTransform, trackingFeatures) {
    return new Promise(async (resolve, reject) => {
      this.workerTrackDone = (data) => {
        resolve(data.modelViewTransform);
      }
      const {worldCoords, screenCoords} = trackingFeatures;
      this.worker.postMessage({type: 'trackUpdate', modelViewTransform, worldCoords, screenCoords,
                              tiltDeg: this.tiltHintDeg === undefined ? null : this.tiltHintDeg,
                              gravity: this._gravityCv()});
    });
  }

  _glModelViewMatrix(modelViewTransform, targetIndex) {
    const height = this.markerDimensions[targetIndex][1];

    // Question: can someone verify this interpreation is correct? 
    // I'm not very convinced, but more like trial and error and works......
    //
    // First, opengl has y coordinate system go from bottom to top, while the marker corrdinate goes from top to bottom,
    //    since the modelViewTransform is estimated in marker coordinate, we need to apply this transform before modelViewTransform
    //    I can see why y = h - y*, but why z = z* ? should we intepret it as rotate 90 deg along x-axis and then translate y by h?
    //
    //    [1  0  0  0]
    //    [0 -1  0  h]
    //    [0  0 -1  0]
    //    [0  0  0  1]
    //    
    //    This is tested that if we reverse marker coordinate from bottom to top and estimate the modelViewTransform,
    //    then the above matrix is not necessary.
    //
    // Second, in opengl, positive z is away from camera, so we rotate 90 deg along x-axis after transform to fix the axis mismatch
    //    [1  1  0  0]
    //    [0 -1  0  0]
    //    [0  0 -1  0]
    //    [0  0  0  1]
    //
    // all together, the combined matrix is
    //
    //    [1  1  0  0]   [m00, m01, m02, m03]   [1  0  0  0]
    //    [0 -1  0  0]   [m10, m11, m12, m13]   [0 -1  0  h]
    //    [0  0 -1  0]   [m20, m21, m22, m23]   [0  0 -1  0]
    //    [0  0  0  1]   [  0    0    0    1]   [0  0  0  1]
    //
    //    [ m00,  -m01,  -m02,  (m01 * h + m03) ]
    //    [-m10,   m11,   m12, -(m11 * h + m13) ]
    //  = [-m20,   m21,   m22, -(m21 * h + m23) ]
    //    [   0,     0,     0,                1 ]
    //
    //
    // Finally, in threejs, matrix is represented in col by row, so we transpose it, and get below:
    const openGLWorldMatrix = [
      modelViewTransform[0][0], -modelViewTransform[1][0], -modelViewTransform[2][0], 0,
      -modelViewTransform[0][1], modelViewTransform[1][1], modelViewTransform[2][1], 0,
      -modelViewTransform[0][2], modelViewTransform[1][2], modelViewTransform[2][2], 0,
      modelViewTransform[0][1] * height + modelViewTransform[0][3], -(modelViewTransform[1][1] * height + modelViewTransform[1][3]), -(modelViewTransform[2][1] * height + modelViewTransform[2][3]), 1
    ];
    return openGLWorldMatrix;
  }

  // build openGL projection matrix
  // ref: https://strawlab.org/2011/11/05/augmented-reality-with-OpenGL/
  _glProjectionMatrix({projectionTransform, width, height, near, far}) {
    const proj = [
      [2 * projectionTransform[0][0] / width, 0, -(2 * projectionTransform[0][2] / width - 1), 0],
      [0, 2 * projectionTransform[1][1] / height, -(2 * projectionTransform[1][2] / height - 1), 0],
      [0, 0, -(far + near) / (far - near), -2 * far * near / (far - near)],
      [0, 0, -1, 0]
    ];
    const projMatrix = [];
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
	projMatrix.push(proj[j][i]);
      }
    }
    return projMatrix;
  }
}

export {
 Controller
}
