import * as tf from '@tensorflow/tfjs';
import {buildModelViewProjectionTransform, computeScreenCoordiate} from '../estimation/utils.js';
import {mapToCylinder, getCylinderCalibration} from '../utils/cylindrical.js';

const AR2_DEFAULT_TS = 6;
const AR2_DEFAULT_TS_GAP = 1;
const AR2_SEARCH_SIZE = 10;
const AR2_SEARCH_GAP = 1;
const AR2_SIM_THRESH = 0.8;
// Under vertical tilt the camera resolves the label at cos(tilt) of its
// head-on vertical resolution, so the NCC score of a CORRECT correspondence
// falls even when nothing is wrong. Holding a flat 0.8 therefore rejects good
// points purely for being viewed at an angle -- measured on device as SIM
// sitting at 0.50-0.55 past ~32 deg of tilt while detection was succeeding,
// which starves the tracker and produces a detect/lose flicker.
// Relax the bar with tilt, but no further than MIN: below that, false matches
// start passing and the pose-continuity gate has to clean up the mess.
const AR2_SIM_THRESH_MIN = 0.6;
const simThreshFor = (tiltDeg) => {
  if (typeof window !== 'undefined') {
    const m = window.location.search.match(/[?&]simthr=([\d.]+)/);
    if (m) return parseFloat(m[1]);
  }
  if (!tiltDeg) return AR2_SIM_THRESH;
  const t = Math.min(1, Math.abs(tiltDeg) / 45);
  return AR2_SIM_THRESH - t * (AR2_SIM_THRESH - AR2_SIM_THRESH_MIN);
};

// CYLINDRICAL FORK: level 0 (509x256, 68 points) rather than level 1
// (255x128, 33 points). Measured worse at first, but that was a confounded
// test -- it became a clear win once bilinear sampling and the screenCoords
// bug below were fixed. Re-test reverted decisions after fixing confounders.
const TRACKING_KEYFRAME = 0; // 0: 256px, 1: 128px

// For some mobile device, only 16bit floating point texture is supported
//   ref: https://www.tensorflow.org/js/guide/platform_environment#precision
// Empirical results shows that modelViewProjectTransform can go up beyond that, resulting in error
// We get around this by dividing the transform matrix by 1000, and then multiply back inside webgl program
const PRECISION_ADJUST = 1000;

class Tracker {
  constructor(markerDimensions, trackingDataList, projectionTransform, inputWidth, inputHeight, debugMode=false) {
    this.markerDimensions = markerDimensions;
    this.trackingDataList = trackingDataList;
    this.projectionTransform = projectionTransform;
    this.debugMode = debugMode;

    // CYLINDRICAL FORK: keep ALL pyramid levels and choose per frame.
    // Upstream pins one level for the whole session (level 1); this fork used
    // to pin level 0. Either way the NCC template is a fixed resolution while
    // the label's apparent size in camera pixels varies with distance, so the
    // template only matches well in a narrow distance band -- measured as
    // SIM 0.94 up close collapsing to 0.56 a short distance back, taking every
    // tracked point with it. Selection now follows the estimated scale.
    this.trackingKeyframeList = [];
    for (let i = 0; i < trackingDataList.length; i++) {
      this.trackingKeyframeList.push(trackingDataList[i]);
    }
    this.lastLevel = [];
    this.scaleEMA = [];
    this.levelWant = [];
    this.levelWantCount = [];
    // ?tkf=0 / ?tkf=1 pins a level for A/B against the adaptive default.
    this.forcedLevel = null;
    if (typeof window !== 'undefined') {
      const q = new URLSearchParams(window.location.search).get('tkf');
      if (q !== null && q !== 'auto') this.forcedLevel = parseInt(q, 10);
    }

    // prebuild feature and marker pixel tensors
    // maxCount pads the feature tensors, and must be computed WITHIN a level:
    // level 0 has ~68 points and level 1 ~33, so a shared max would pad the
    // small level with garbage rows that the matcher would then score.
    const nLevels = this.trackingKeyframeList[0].length;
    this.featurePointsListT = [];
    this.imagePixelsListT = [];
    this.imagePropertiesListT = [];
    for (let i = 0; i < this.trackingKeyframeList.length; i++) {
      this.featurePointsListT[i] = [];
      this.imagePixelsListT[i] = [];
      this.imagePropertiesListT[i] = [];
    }
    for (let l = 0; l < nLevels; l++) {
      let maxCount = 0;
      for (let i = 0; i < this.trackingKeyframeList.length; i++) {
	maxCount = Math.max(maxCount, this.trackingKeyframeList[i][l].points.length);
      }
      for (let i = 0; i < this.trackingKeyframeList.length; i++) {
	const {featurePoints, imagePixels, imageProperties} = this._prebuild(this.trackingKeyframeList[i][l], maxCount);
	this.featurePointsListT[i][l] = featurePoints;
	this.imagePixelsListT[i][l] = imagePixels;
	this.imagePropertiesListT[i][l] = imageProperties;
      }
    }

    this.kernelCaches = {};
  }

  dummyRun(inputT) {
    let transform = [[1,1,1,1], [1,1,1,1], [1,1,1,1]];
    for (let targetIndex = 0; targetIndex < this.featurePointsListT.length; targetIndex++) {
      // Compile the kernels for EVERY level up front. Otherwise the first
      // distance change mid-session stalls on a shader compile.
      for (let l = 0; l < this.featurePointsListT[targetIndex].length; l++) {
	this._trackLevel(inputT, transform, targetIndex, l);
      }
    }
  }

  track(inputImageT, lastModelViewTransform, targetIndex) {
    return this._trackLevel(inputImageT, lastModelViewTransform, targetIndex, null);
  }

  // Apparent scale of the target in camera pixels per target pixel, measured
  // at the label centre (phi ~ 0, where foreshortening is least) by projecting
  // two points a known distance apart through the current pose.
  // Called when a target is acquired from scratch, NOT on recovery. The scale
  // EMA smooths out pose jitter, but that same smoothing makes it stale across
  // a loss: re-acquire at arm's length after tracking up close and the average
  // still says "near" for ~15 frames, so the wrong NCC template is used for the
  // first ~0.4s -- long enough to fail and drop straight back into searching,
  // which is a re-acquisition loop that looks exactly like a tracking failure.
  // Recovery deliberately does not reset it: it resumes the same pose at the
  // same distance, so the existing average is still the right one.
  resetLevelState(targetIndex) {
    this.scaleEMA[targetIndex] = undefined;
    this.levelWant[targetIndex] = undefined;
    this.levelWantCount[targetIndex] = 0;
  }

  _selectLevel(modelViewProjectionTransform, targetIndex) {
    const levels = this.trackingKeyframeList[targetIndex];
    if (this.forcedLevel !== null && levels[this.forcedLevel]) return this.forcedLevel;

    const targetWidth = this.markerDimensions[targetIndex][0];
    const targetHeight = this.markerDimensions[targetIndex][1];
    const d = Math.max(8, targetWidth * 0.05);
    const a = mapToCylinder(targetWidth / 2 - d / 2, targetHeight / 2, targetWidth);
    const b = mapToCylinder(targetWidth / 2 + d / 2, targetHeight / 2, targetWidth);
    const pa = computeScreenCoordiate(modelViewProjectionTransform, a.x, a.y, a.z);
    const pb = computeScreenCoordiate(modelViewProjectionTransform, b.x, b.y, b.z);

    const prev = this.lastLevel[targetIndex] === undefined ? 0 : this.lastLevel[targetIndex];
    if (!pa || !pb) return prev;
    const px = Math.sqrt((pb.x - pa.x) * (pb.x - pa.x) + (pb.y - pa.y) * (pb.y - pa.y));
    if (!(px > 0) || !isFinite(px)) return prev;
    // Apparent scale is measured HORIZONTALLY (two points either side of the
    // label centre). Under vertical tilt the camera resolves the label's
    // vertical detail at only cos(tilt) of that, and NCC is limited by the
    // WORSE axis -- so a purely horizontal measurement picks a template finer
    // than the camera can physically support, and correlates sharp reference
    // detail against a patch that cannot contain it. Measured on device at
    // ~40deg tilt: the tracker found at most 5 points out of ~68, starving the
    // pose refit into either a rank-deficient solve or none at all.
    // Deflate the estimate by cos(tilt) so a coarser, matchable level is chosen.
    const tiltRad = (this.tiltDeg || 0) * Math.PI / 180;
    const raw = (px / d) * Math.max(0.35, Math.cos(tiltRad));

    // The scale is derived from the PREVIOUS frame's pose, which jitters, so a
    // raw per-frame decision flickers between levels while the bottle is
    // standing still. Smooth it before deciding: real distance changes move
    // this average within a few frames, pose noise never does.
    const ema = this.scaleEMA[targetIndex] === undefined
      ? raw : this.scaleEMA[targetIndex] * 0.85 + raw * 0.15;
    this.scaleEMA[targetIndex] = ema;

    let best = prev, bestErr = Infinity, prevErr = Infinity;
    for (let l = 0; l < levels.length; l++) {
      const err = Math.abs(Math.log(levels[l].scale / ema));
      if (l === prev) prevErr = err;
      if (err < bestErr) { bestErr = err; best = l; }
    }
    // Hysteresis, then debounce. The levels are a factor of 2 apart (0.69 in
    // log units), so 0.25 keeps the switch well clear of the midpoint, and the
    // candidate must also hold for several consecutive frames -- each switch
    // swaps the NCC template, so a flip that immediately reverses costs points
    // for nothing.
    if (best !== prev && !(prevErr - bestErr > 0.25)) best = prev;
    if (best !== prev) {
      if (this.levelWant[targetIndex] === best) {
	this.levelWantCount[targetIndex] = (this.levelWantCount[targetIndex] || 0) + 1;
      } else {
	this.levelWant[targetIndex] = best;
	this.levelWantCount[targetIndex] = 1;
      }
      if (this.levelWantCount[targetIndex] < 8) best = prev;
    } else {
      this.levelWantCount[targetIndex] = 0;
    }
    this.lastLevel[targetIndex] = best;
    return best;
  }

  _trackLevel(inputImageT, lastModelViewTransform, targetIndex, forceLevel) {
    let debugExtra = {};

    const modelViewProjectionTransform = buildModelViewProjectionTransform(this.projectionTransform, lastModelViewTransform);
    const modelViewProjectionTransformT = this._buildAdjustedModelViewTransform(modelViewProjectionTransform);

    const markerWidth = this.markerDimensions[targetIndex][0];
    const markerHeight = this.markerDimensions[targetIndex][1];
    const level = forceLevel !== null && forceLevel !== undefined
      ? forceLevel : this._selectLevel(modelViewProjectionTransform, targetIndex);
    const keyframeWidth = this.trackingKeyframeList[targetIndex][level].width;
    const keyframeHeight = this.trackingKeyframeList[targetIndex][level].height;

    const featurePointsT = this.featurePointsListT[targetIndex][level];
    const imagePixelsT = this.imagePixelsListT[targetIndex][level];
    const imagePropertiesT = this.imagePropertiesListT[targetIndex][level];

    const projectedImageT = this._computeProjection(modelViewProjectionTransformT, inputImageT, targetIndex, level);

    const {matchingPointsT, simT} = this._computeMatching(featurePointsT, imagePixelsT, imagePropertiesT, projectedImageT);

    const matchingPoints = matchingPointsT.arraySync();
    const sim = simT.arraySync();

    const trackingFrame = this.trackingKeyframeList[targetIndex][level];
    const simThresh = simThreshFor(this.tiltDeg);
    const worldCoords = [];
    const screenCoords = [];
    const goodTrack = [];

    for (let i = 0; i < matchingPoints.length; i++) {
      // Guard against float32 cancellation in the NCC sums fabricating values
      // outside [-1,1] on numerically-degenerate (flat) patches.
      const simClamped = Math.max(-1, Math.min(1, sim[i]));
      if (simClamped > simThresh && i < trackingFrame.points.length) {
	goodTrack.push(i);
	// CYLINDRICAL FORK. Two separate fixes here:
	//  - worldCoords must be the point's position ON THE CYLINDER, not the
	//    flat (x, y, 0) upstream assumes.
	//  - screenCoords: upstream feeds the MATCHED point's raw 2D coords to
	//    computeScreenCoordiate. On a curved target that matched point also
	//    has to be lifted onto the cylinder first, otherwise the projection
	//    uses a world-x that does not correspond to the pixel it matched.
	const worldPoint = mapToCylinder(trackingFrame.points[i].x / trackingFrame.scale, trackingFrame.points[i].y / trackingFrame.scale, markerWidth);
	const matchedWorldPoint = mapToCylinder(matchingPoints[i][0], matchingPoints[i][1], markerWidth);
	const point = computeScreenCoordiate(modelViewProjectionTransform, matchedWorldPoint.x, matchedWorldPoint.y, matchedWorldPoint.z);
	screenCoords.push(point);
	worldCoords.push(worldPoint);
      }
    }

    if (this.debugMode) {
      // `sim` is what the on-screen HUD reports -- cheap, already on the CPU.
      // The image/point tensors are NOT: an unconditional arraySync() of GPU
      // tensors every frame measurably degraded tracking, so those stay behind
      // an explicit opt-in rather than riding along with debugMode.
      debugExtra = {goodTrack, trackedPoints: screenCoords, sim};
      if (typeof window !== 'undefined' && window.__mindarCaptureImages) {
	debugExtra.projectedImage = projectedImageT.arraySync();
	debugExtra.matchingPoints = matchingPointsT.arraySync();
      }
    }

    // tensors cleanup
    modelViewProjectionTransformT.dispose();
    projectedImageT.dispose();
    matchingPointsT.dispose();
    simT.dispose();

    debugExtra.level = level;
    debugExtra.levelW = keyframeWidth;
    debugExtra.simThresh = simThresh;
    return {worldCoords, screenCoords, debugExtra};
  }

  _computeMatching(featurePointsT, imagePixelsT, imagePropertiesT, projectedImageT) {
    // Cache key: targetWidth/targetHeight are interpolated into the shader as
    // literals and featureCount fixes the output shape, so a single cached
    // program cannot serve two pyramid levels.
    const templateOneSize = AR2_DEFAULT_TS;
    const templateSize = templateOneSize * 2 + 1;
    const templateGap = AR2_DEFAULT_TS_GAP;
    const searchOneSize = AR2_SEARCH_SIZE * templateGap;
    const searchGap = AR2_SEARCH_GAP;
    const searchSize = searchOneSize * 2 + 1;
    const targetHeight = projectedImageT.shape[0];
    const targetWidth = projectedImageT.shape[1];
    const featureCount = featurePointsT.shape[0];

    const matchKey = featureCount + "-" + targetWidth + "-" + targetHeight;
    if (!this.kernelCaches.computeMatching) this.kernelCaches.computeMatching = {};
    if (!this.kernelCaches.computeMatching[matchKey]) {
      const kernel1 = {
	variableNames: ['features', 'markerPixels', 'markerProperties', 'targetPixels'],
	outputShape: [featureCount, searchSize * searchSize],
	userCode: `
	  void main() {
	    ivec2 coords = getOutputCoords();

	    int featureIndex = coords[0];
	    int searchOffsetIndex = coords[1];

	    int markerWidth = int(getMarkerProperties(0));
	    int markerHeight = int(getMarkerProperties(1));
	    float markerScale = getMarkerProperties(2);

	    int searchOffsetX = imod(searchOffsetIndex, ${searchSize}) * ${searchGap};
	    int searchOffsetY = searchOffsetIndex / ${searchSize} * ${searchGap};

	    int sCenterX = int(getFeatures(featureIndex, 0) * markerScale);
	    int sCenterY = int(getFeatures(featureIndex, 1) * markerScale);

	    int sx = sCenterX + searchOffsetX - ${searchOneSize};
	    int sy = sCenterY + searchOffsetY - ${searchOneSize};

	    if (sx < ${templateOneSize} || sx >= (${targetWidth} - ${templateOneSize}) || sy < ${templateOneSize} || sy >= (${targetHeight} - ${templateOneSize})) {
	      setOutput(-2.);
	    } 
	    else {
	      float sumPoint = 0.;
	      float sumPointSquare = 0.;
	      float sumTemplate = 0.;
	      float sumTemplateSquare = 0.;
	      float sumPointTemplate = 0.;

	      for (int templateOffsetY = 0; templateOffsetY < ${templateSize}; templateOffsetY++) {
		for (int templateOffsetX = 0; templateOffsetX < ${templateSize}; templateOffsetX++) {
		  int fx2 = sCenterX + templateOffsetX - ${templateOneSize};
		  int fy2 = sCenterY + templateOffsetY - ${templateOneSize};

		  int sx2 = sx + templateOffsetX - ${templateOneSize};
		  int sy2 = sy + templateOffsetY - ${templateOneSize};

		  int markerPixelIndex = fy2 * markerWidth + fx2;
		  float markerPixel = getMarkerPixels(markerPixelIndex);
		  float targetPixel = getTargetPixels(sy2, sx2);

		  sumTemplate += markerPixel;
		  sumTemplateSquare += markerPixel * markerPixel;
		  sumPoint += targetPixel;
		  sumPointSquare += targetPixel * targetPixel;
		  sumPointTemplate += targetPixel * markerPixel;
		}
	      }

	      // Normalized cross-correlation
	      // !important divide first avoid overflow (e.g. sumPoint / count * sumPoint)
	      float count = float(${templateSize} * ${templateSize});
	      float pointVariance = sqrt(sumPointSquare - sumPoint / count * sumPoint);
	      float templateVariance = sqrt(sumTemplateSquare - sumTemplate / count * sumTemplate);

	      // CYLINDRICAL FORK: threshold raised from 1e-7 to 10.0. 1e-7 is far
	      // too small relative to float32 precision here. pointVariance is
	      // sqrt(sum((x-xbar)^2)) = sqrt(n)*sigma, so with n=169 even a
	      // threshold of 0.5 only rejects patches with sigma < 0.04 grey
	      // levels, while cancellation on sums of order 1e7 can fabricate
	      // values near 1.4 -- which then sail past AR2_SIM_THRESH as a
	      // "perfect" match. 10.0 is sigma ~0.77 grey levels: still
	      // permissive for any real image patch, but it rejects degenerate
	      // flat ones. The clamp in track() is a backstop, not the defence.
	      if (pointVariance < 10.0) {
		setOutput(-3.);
	      } else if (templateVariance < 10.0) {
		//setOutput(sumTemplate);
		setOutput(-4.);
	      } else {
		sumPointTemplate -= sumPoint / count * sumTemplate;
		float sim = sumPointTemplate / pointVariance / templateVariance;  
		setOutput(sim);
	      }
	    }
	  }
	`
      };

      const kernel2 = {
	variableNames: ['featurePoints', 'markerProperties', 'maxIndex'],
	outputShape: [featureCount, 2], // [x, y]
	userCode: `
	  void main() {
	    ivec2 coords = getOutputCoords();

	    float markerScale = getMarkerProperties(2);

	    int featureIndex = coords[0];

	    int maxIndex = int(getMaxIndex(featureIndex));
	    int searchLocationIndex = maxIndex / ${searchSize * searchSize};
	    int searchOffsetIndex = imod(maxIndex, ${searchSize * searchSize});

	    if (coords[1] == 0) {
	      int searchOffsetX = imod(searchOffsetIndex, ${searchSize}) * ${searchGap};
	      setOutput(getFeaturePoints(featureIndex, 0) + float(searchOffsetX - ${searchOneSize}) / markerScale);
	    }
	    else if (coords[1] == 1) {
	      int searchOffsetY = searchOffsetIndex / ${searchSize} * ${searchGap};
	      setOutput(getFeaturePoints(featureIndex, 1) + float(searchOffsetY - ${searchOneSize}) / markerScale);
	    }
	  }
	`
      }

      const kernel3 = {
	variableNames: ['sims', 'maxIndex'],
	outputShape: [featureCount],
	userCode: `
	  void main() {
	    int featureIndex = getOutputCoords();
	    int maxIndex = int(getMaxIndex(featureIndex));
	    setOutput(getSims(featureIndex, maxIndex));
	  }
	`
      }

      this.kernelCaches.computeMatching[matchKey] = [kernel1, kernel2, kernel3];
    }

    return tf.tidy(() => {
      const programs = this.kernelCaches.computeMatching[matchKey];
      const allSims = this._compileAndRun(programs[0], [featurePointsT, imagePixelsT, imagePropertiesT, projectedImageT]);
      const maxIndex = allSims.argMax(1);
      const matchingPointsT = this._compileAndRun(programs[1], [featurePointsT, imagePropertiesT, maxIndex]);
      const simT = this._compileAndRun(programs[2], [allSims, maxIndex]);
      return {matchingPointsT, simT};
    });
  }

  _computeProjection(modelViewProjectionTransformT, inputImageT, targetIndex, level) {
    const markerWidth = this.trackingKeyframeList[targetIndex][level].width;
    const markerHeight = this.trackingKeyframeList[targetIndex][level].height;
    const markerScale = this.trackingKeyframeList[targetIndex][level].scale;
    // Full TARGET width in pixels -- the kernel converts keyframe coords to
    // target coords via markerScale, so the cylinder maths must use this, not
    // the keyframe width.
    const targetWidth = this.markerDimensions[targetIndex][0];
    const cal = getCylinderCalibration();
    const circumferencePx = targetWidth * (cal.circumferenceMM / cal.targetWidthMM);
    // Calibration is baked into the GLSL as literals, so it MUST be part of the
    // cache key -- otherwise ?circumference=&labelwidth=&phase= silently reuse
    // a kernel compiled with the previous values.
    const kernelKey = markerWidth + "-" + markerHeight + "-" + markerScale
                    + "-" + targetWidth.toFixed(3) + "-" + circumferencePx.toFixed(3)
                    + "-" + cal.phaseU.toFixed(6);

    if (!this.kernelCaches.computeProjection) {
      this.kernelCaches.computeProjection = {};
    }

    if (!this.kernelCaches.computeProjection[kernelKey]) {
      const kernel = {
	variableNames: ['M', 'pixel'],
	outputShape: [markerHeight, markerWidth],
	userCode: `
	  void main() {
	      ivec2 coords = getOutputCoords();

	      float m00 = getM(0, 0) * ${PRECISION_ADJUST}.;
	      float m01 = getM(0, 1) * ${PRECISION_ADJUST}.;
	      float m02 = getM(0, 2) * ${PRECISION_ADJUST}.;
	      float m03 = getM(0, 3) * ${PRECISION_ADJUST}.;
	      float m10 = getM(1, 0) * ${PRECISION_ADJUST}.;
	      float m11 = getM(1, 1) * ${PRECISION_ADJUST}.;
	      float m12 = getM(1, 2) * ${PRECISION_ADJUST}.;
	      float m13 = getM(1, 3) * ${PRECISION_ADJUST}.;
	      float m20 = getM(2, 0) * ${PRECISION_ADJUST}.;
	      float m21 = getM(2, 1) * ${PRECISION_ADJUST}.;
	      float m22 = getM(2, 2) * ${PRECISION_ADJUST}.;
	      float m23 = getM(2, 3) * ${PRECISION_ADJUST}.;

	      float py = float(coords[0]) / float(${markerScale});
	      float px = float(coords[1]) / float(${markerScale});

	      // Cylindrical world position -- must match mapToCylinder() in JS
	      // exactly (Y unchanged, circle component in X/Z).
	      float R = ${circumferencePx.toFixed(6)} / (2.0 * 3.14159265358979);
	      float arcAngle = (${targetWidth.toFixed(6)} / ${circumferencePx.toFixed(6)}) * 2.0 * 3.14159265358979;
	      float u = px / ${targetWidth.toFixed(6)};
	      float phi = (u - ${cal.phaseU.toFixed(6)}) * arcAngle;
	      float x = ${targetWidth.toFixed(6)} / 2.0 + R * sin(phi);
	      float y = py;
	      float z = R * (1.0 - cos(phi));

	      float uz = (x * m20) + (y * m21) + (z * m22) + m23;
	      float oneOverUz = 1. / uz;

	      float ux = (x * m00) + (y * m01) + (z * m02) + m03;
	      float uy = (x * m10) + (y * m11) + (z * m12) + m13;

	      ux = ux * oneOverUz;
	      uy = uy * oneOverUz;

	      // Bilinear rather than nearest-neighbour: near high curvature a
	      // fixed keyframe step maps to a sub-pixel live-image step, and
	      // nearest-neighbour renders that as blocky repeated pixels --
	      // destroying exactly the local contrast the NCC needs.
	      float ux0 = floor(ux);
	      float uy0 = floor(uy);
	      float fx = ux - ux0;
	      float fy = uy - uy0;
	      float p00 = getPixel(int(uy0), int(ux0));
	      float p10 = getPixel(int(uy0), int(ux0) + 1);
	      float p01 = getPixel(int(uy0) + 1, int(ux0));
	      float p11 = getPixel(int(uy0) + 1, int(ux0) + 1);
	      float pixelValue = p00 * (1.0 - fx) * (1.0 - fy)
	                        + p10 * fx * (1.0 - fy)
	                        + p01 * (1.0 - fx) * fy
	                        + p11 * fx * fy;
	      setOutput(pixelValue);
	    }
	`
      };

      this.kernelCaches.computeProjection[kernelKey] = kernel;
    }

    return tf.tidy(() => {
      const program = this.kernelCaches.computeProjection[kernelKey];
      const result = this._compileAndRun(program, [modelViewProjectionTransformT, inputImageT]);
      return result;
    });
  }
  
  _buildAdjustedModelViewTransform(modelViewProjectionTransform) {
    return tf.tidy(() => {
      let modelViewProjectionTransformAdjusted = [];
      for (let i = 0; i < modelViewProjectionTransform.length; i++) {
	modelViewProjectionTransformAdjusted.push([]);
	for (let j = 0; j < modelViewProjectionTransform[i].length; j++) {
	  modelViewProjectionTransformAdjusted[i].push(modelViewProjectionTransform[i][j] / PRECISION_ADJUST);
	}
      }
      const t = tf.tensor(modelViewProjectionTransformAdjusted, [3, 4]);
      return t;
    });
  }

  _prebuild(trackingFrame, maxCount) {
    return tf.tidy(() => {
      const scale = trackingFrame.scale;

      const p = [];
      for (let k = 0; k < maxCount; k++) {
	if (k < trackingFrame.points.length) {
	  p.push([trackingFrame.points[k].x / scale, trackingFrame.points[k].y / scale]);
	} else {
	  p.push([-1, -1]);
	}
      }
      const imagePixels = tf.tensor(trackingFrame.data, [trackingFrame.width * trackingFrame.height]);
      const imageProperties = tf.tensor([trackingFrame.width, trackingFrame.height, trackingFrame.scale], [3]);
      const featurePoints = tf.tensor(p, [p.length, 2], 'float32');

      return {
	featurePoints,
	imagePixels,
	imageProperties
      }
    });
  }

  _compileAndRun(program, inputs) {
    const outInfo = tf.backend().compileAndRun(program, inputs);
    return tf.engine().makeTensorFromDataId(outInfo.dataId, outInfo.shape, outInfo.dtype);
  }
}

export {
  Tracker
};
