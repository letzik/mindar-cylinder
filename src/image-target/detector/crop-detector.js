import * as tf from '@tensorflow/tfjs';
import {Detector} from './detector.js';
import {buildModelViewProjectionTransform, computeScreenCoordiate} from '../estimation/utils.js';

class CropDetector {
  constructor(width, height, debugMode=false) {
    this.debugMode = debugMode;
    this.width = width;
    this.height = height;

    // nearest power of 2, min dimensions 
    let minDimension = Math.min(width, height) / 2;
    let cropSize = Math.pow( 2, Math.round( Math.log( minDimension ) / Math.log( 2 ) ) ); 
    this.cropSize = cropSize;

    this.detector = new Detector(cropSize, cropSize, debugMode);

    /* WHOLE-FRAME PASS, downscaled.
     *
     * The crop above is 512px on a 1280x960 feed, and a label held at a natural
     * arm's length is BIGGER than that: 921px at 150mm, 690px at 200mm. So the
     * detector was only ever seeing 56-74% of it, and acquisition only worked
     * once the viewer had backed off past ~280mm where it finally fit ("move
     * forward and backwards before it recognises") -- not a sensitivity
     * problem, a field-of-view one.
     *
     * Downscaling the entire frame to crop-sized keeps the whole label in view
     * at any distance. It resolves less fine detail, but the compiled target is
     * a scale pyramid, so a large label simply matches a smaller level. */
    this.fullW = cropSize;
    this.fullH = Math.round(cropSize * height / width);
    this.fullDetector = new Detector(this.fullW, this.fullH, debugMode);

    this.kernelCaches = {};
    this.lastRandomIndex = 0;
    this.sweepIndex = 0;
  }

  detect(inputImageT) { // crop center
    const startY = Math.floor(this.height / 2 - this.cropSize / 2);
    const startX = Math.floor(this.width / 2 - this.cropSize / 2);
    const result = this._detect(inputImageT, startX, startY);

    if (this.debugMode) {
      result.debugExtra.crop = {startX, startY, cropSize: this.cropSize}; 
    }
    return result;
  }

  // CYLINDRICAL FORK: two changes to how the search window moves.
  //
  // 1. FULL-FRAME COVERAGE. Upstream computes startX as
  //       width/2 - cropSize + dx * cropSize/2
  //    then clamps into range. On a 1280x960 feed with cropSize 512 that gives
  //    x = 128, 384, 640, covering 128..1152 -- the outer ~128px columns on
  //    each side are NEVER searched, so a target held near the left or right
  //    edge can never be acquired. Spreading the positions evenly over
  //    (width - cropSize) covers the whole frame at identical cost.
  //
  // 2. PRIORITY CROP. Only ~21% of the frame is examined per pass, and the
  //    9-position cycle means a given region gets looked at once every 9
  //    frames. That is the wrong allocation: the viewer is aiming at the thing
  //    they want scanned, so the centre deserves more than 1/9 of the attempts,
  //    and after a loss the place it was last seen deserves more still. Every
  //    other frame now goes to that priority location, which roughly halves
  //    time-to-acquire for a normally-aimed phone without adding any work.
  detectMoving(inputImageT, hint) {
    const i = this.lastRandomIndex;
    this.lastRandomIndex = (i + 1) % 3;

    // Three-way rotation: the priority location, the whole frame, then one cell
    // of the sweep. The whole-frame pass covers the centre too, so the priority
    // location still gets looked at roughly two frames in three.
    if (i % 3 === 1) return this._detectFull(inputImageT);

    let startX, startY;
    if (i % 3 === 0) {
      // Priority pass: last known location if we have one, else frame centre.
      const cx = (hint && isFinite(hint.x)) ? hint.x : this.width / 2;
      const cy = (hint && isFinite(hint.y)) ? hint.y : this.height / 2;
      startX = Math.floor(cx - this.cropSize / 2);
      startY = Math.floor(cy - this.cropSize / 2);
    } else {
      // Sweep pass: 3x3 spread evenly across the WHOLE frame. The sweep index
      // advances on its own counter -- deriving it from the alternating index
      // means only a subset of the 9 cells is ever reached, which just trades
      // one blind spot for another.
      const k = this.sweepIndex % 9;
      this.sweepIndex = (this.sweepIndex + 1) % 9;
      const dx = k % 3;
      const dy = Math.floor(k / 3);
      startX = Math.floor(dx * (this.width - this.cropSize) / 2);
      startY = Math.floor(dy * (this.height - this.cropSize) / 2);
    }

    if (startX < 0) startX = 0;
    if (startY < 0) startY = 0;
    if (startX > this.width - this.cropSize) startX = this.width - this.cropSize;
    if (startY > this.height - this.cropSize) startY = this.height - this.cropSize;

    const result = this._detect(inputImageT, startX, startY);
    if (this.debugMode) {
      result.debugExtra.crop = {startX, startY, cropSize: this.cropSize};
    }
    return result;
  }

  _detectFull(inputImageT) {
    const scaleX = this.width / this.fullW;
    const scaleY = this.height / this.fullH;
    const resized = tf.tidy(() => tf.image
      .resizeBilinear(inputImageT.expandDims(2), [this.fullH, this.fullW])
      .squeeze([2]));
    const { featurePoints, debugExtra } = this.fullDetector.detect(resized);
    // Back to full-frame coordinates: everything downstream (pose solving, the
    // last-known-position hint) works in camera pixels.
    featurePoints.forEach((p) => { p.x *= scaleX; p.y *= scaleY; });
    resized.dispose();
    if (this.debugMode) {
      debugExtra.crop = { startX: 0, startY: 0, cropSize: this.width, full: true };
    }
    return { featurePoints, debugExtra };
  }

  _detect(inputImageT, startX, startY) {
    const cropInputImageT = inputImageT.slice([startY, startX], [this.cropSize, this.cropSize]);
    const {featurePoints, debugExtra} = this.detector.detect(cropInputImageT);
    featurePoints.forEach((p) => {
      p.x += startX;
      p.y += startY;
    });
    if (this.debugMode) {
      debugExtra.projectedImage = cropInputImageT.arraySync();
    }
    cropInputImageT.dispose();
    return {featurePoints: featurePoints, debugExtra};
  }
}

export {
  CropDetector
};
