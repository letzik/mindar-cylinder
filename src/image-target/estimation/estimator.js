import {estimate, medianReprojErr} from './estimate.js';
import {refineUpright} from './gravity.js';
import {refineEstimate} from './refine-estimate.js';

class Estimator {
  constructor(projectionTransform) {
    this.projectionTransform = projectionTransform;
  }

  // Solve homography between screen points and world points using Direct Linear Transformation
  // then decompose homography into rotation and translation matrix (i.e. modelViewTransform)
  estimate({screenCoords, worldCoords, gravity = null}) {
    const modelViewTransform = estimate({screenCoords, worldCoords, projectionTransform: this.projectionTransform, gravity});
    return modelViewTransform;
  }

  // Given an initial guess of the modelViewTransform and new pairs of screen-world coordinates, 
  // use Iterative Closest Point to refine the transformation
  //refineEstimate({initialModelViewTransform, screenCoords, worldCoords}) {
  refineEstimate({initialModelViewTransform, worldCoords, screenCoords, tiltDeg, gravity = null}) {
    const K = this.projectionTransform;
    const updatedModelViewTransform = refineEstimate({initialModelViewTransform, worldCoords, screenCoords, projectionTransform: K, tiltDeg});
    // Keep the tracked pose upright (see gravity.js) unless the
    // upright fit is clearly worse -- then the bottle really is tilted (held in
    // the hand) and the free 6-DOF pose stands.
    if (updatedModelViewTransform && gravity && worldCoords.length >= 6) {
      let u = null;
      try { u = refineUpright({initialModelViewTransform: updatedModelViewTransform, worldCoords, screenCoords, projectionTransform: K, g: gravity, iterations: 6}); } catch (e) { u = null; }
      if (u && !u.some((r) => r.some((v) => !isFinite(v)))) {
        const eu = medianReprojErr(u, worldCoords, screenCoords, K);
        const ef = medianReprojErr(updatedModelViewTransform, worldCoords, screenCoords, K);
        if (eu <= Math.max(ef * 1.5, ef + 1.5)) return u;
      }
    }
    return updatedModelViewTransform;
  }
}

export {
  Estimator,
}
