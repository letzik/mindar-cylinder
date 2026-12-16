import TinyQueue from 'tinyqueue';
import {compute as hammingCompute} from './hamming-distance.js';
import {computeHoughMatches} from './hough.js';
import {computeHomography} from './ransacHomography.js';
import {computeCylindricalPose, findInlierMatches as findCylindricalInliers, unprojectToCylinder} from './cylindrical-pose.js';
import {multiplyPointHomographyInhomogenous, matrixInverse33} from '../utils/geometry.js';

const INLIER_THRESHOLD = 3;
//const MIN_NUM_INLIERS = 8;  //default
const MIN_NUM_INLIERS = 6;
const CLUSTER_MAX_POP = 8;
const HAMMING_THRESHOLD = 0.7;

// match list of querpoints against pre-built list of keyframes
// CYLINDER: when projectionTransform is supplied the verification stage models
// the target as a CYLINDER (RANSAC PnP + reprojection through the curved
// surface) instead of a plane (homography). Without it the original planar path
// runs unchanged, so flat targets are untouched.
const match = ({keyframe, querypoints, querywidth, queryheight, debugMode, projectionTransform, targetWidth}) => {
  // A TILT VARIANT is already a projection of the cylinder, so its keypoints do
  // not live on the flat label -- running the cylindrical verifier on them would
  // model the curvature twice. When the variant matches the camera's actual
  // elevation the two images differ by roughly a homography, so the PLANAR
  // verifier is the correct one there. The curvature is undone later, in
  // matcher.js, when world coordinates are computed.
  const isVariant = keyframe.tiltDeg !== null && keyframe.tiltDeg !== undefined;
  const cylindrical = !isVariant && !!projectionTransform && !!targetWidth;
  let debugExtra = {};

  const matches = [];
  for (let j = 0; j < querypoints.length; j++) {
    const querypoint = querypoints[j];
    const keypoints = querypoint.maxima? keyframe.maximaPoints: keyframe.minimaPoints;
    if (keypoints.length === 0) continue;

    const rootNode = querypoint.maxima? keyframe.maximaPointsCluster.rootNode: keyframe.minimaPointsCluster.rootNode;

    const keypointIndexes = [];
    const queue = new TinyQueue([], (a1, a2) => {return a1.d - a2.d});

    // query all potential keypoints
    _query({node: rootNode, keypoints, querypoint, queue, keypointIndexes, numPop: 0});

    let bestIndex = -1;
    let bestD1 = Number.MAX_SAFE_INTEGER;
    let bestD2 = Number.MAX_SAFE_INTEGER;

    for (let k = 0; k < keypointIndexes.length; k++) {
      const keypoint = keypoints[keypointIndexes[k]];

      const d = hammingCompute({v1: keypoint.descriptors, v2: querypoint.descriptors});
      if (d < bestD1) {
	bestD2 = bestD1;
	bestD1 = d;
	bestIndex = keypointIndexes[k];
      } else if (d < bestD2) {
	bestD2 = d;
      }
    }
    if (bestIndex !== -1 && (bestD2 === Number.MAX_SAFE_INTEGER || (1.0 * bestD1 / bestD2) < HAMMING_THRESHOLD)) {
      matches.push({querypoint, keypoint: keypoints[bestIndex]});
    }
  }

  if (debugMode) {
    debugExtra.matches = matches;
  }

  if (matches.length < MIN_NUM_INLIERS) return {debugExtra};

  const houghMatches = computeHoughMatches({
    keywidth: keyframe.width,
    keyheight: keyframe.height,
    querywidth,
    queryheight,
    matches,
  });

  if (debugMode) {
    debugExtra.houghMatches = houghMatches;
  }

  // Cylinder vs planar, best-of-both.
  //
  // Neither model wins everywhere, measured on synthetic scenes with a flat
  // control (test/harness.mjs). Inliers recovered out of 24 true:
  //     half-arc:   +-10  +-20  +-30  +-45  +-60  +-75
  //     planar:       24    24    20    17    12     8
  //     cylindrical:  24     8    24    24    24    17
  // The planar fit collapses as the visible arc widens -- that IS the "aim at
  // the S" symptom. But below ~20deg the label is so nearly flat that PnP goes
  // rank-deficient and does worse. So: always fit the cheap planar model, and
  // only pay for the cylindrical one when planar is visibly struggling, then
  // keep whichever explains more matches. Never worse than upstream, much
  // better on a wide arc.
  const planarH = computeHomography({
    srcPoints: houghMatches.map((m) => [m.keypoint.x, m.keypoint.y]),
    dstPoints: houghMatches.map((m) => [m.querypoint.x, m.querypoint.y]),
    keyframe,
  });
  const planarInliers = planarH
    ? _findInlierMatches({H: planarH, matches: houghMatches, threshold: INLIER_THRESHOLD})
    : [];

  let model = planarH ? {type: 'planar', H: planarH} : null;
  let inlierMatches = planarInliers;

  // "Struggling" = the planar model explains less than most of the candidates,
  // which is what a curved target looks like. Skips the PnP cost entirely in
  // the easy, near-fronto-parallel case.
  // Two-sided gate. Upper bound: only bother when the planar model is
  // struggling (a curved target). LOWER bound: require the planar fit to
  // explain SOMETHING first -- otherwise, when there is no target in frame at
  // all, every keyframe looks "struggling" and we pay for the expensive fit on
  // pure noise. That is the search-phase cost, and it is when the phone can
  // least afford it (measured: 20fps while searching, ~40fps once locked).
  if (cylindrical && planarInliers.length >= 4 && planarInliers.length < houghMatches.length * 0.7) {
    const pose = computeCylindricalPose({matches: houghMatches, keyframe, projectionTransform, targetWidth, seedHomography: planarH});
    if (pose) {
      const cylInliers = findCylindricalInliers({pose, matches: houghMatches, keyframe, projectionTransform, targetWidth, threshold: INLIER_THRESHOLD});
      if (cylInliers.length > inlierMatches.length) {
        model = {type: 'cylindrical', pose};
        inlierMatches = cylInliers;
      }
    }
  }

  if (model === null) return {debugExtra};
  const H = model.type === 'planar' ? model.H : model.pose;

  if (debugMode) {
    debugExtra.inlierMatches = inlierMatches;
  }

  if (inlierMatches.length < MIN_NUM_INLIERS) return {debugExtra}; 

  // do another loop of match using the homography
  // A pose cannot be inverted like a homography, so the cylindrical path casts
  // the camera ray for each query pixel and intersects it with the cylinder.
  const HInv = model.type === 'cylindrical' ? null : matrixInverse33(H, 0.00001);
  const dThreshold2 = 10 * 10;
  const matches2 = [];
  for (let j = 0; j < querypoints.length; j++) {
    const querypoint = querypoints[j];
    const mapquerypoint = model.type === 'cylindrical'
      ? unprojectToCylinder(model.pose, projectionTransform, querypoint.x, querypoint.y, targetWidth, keyframe.scale)
      : multiplyPointHomographyInhomogenous([querypoint.x, querypoint.y], HInv);
    if (mapquerypoint === null) continue;   // ray missed the bottle entirely

    let bestIndex = -1;
    let bestD1 = Number.MAX_SAFE_INTEGER;
    let bestD2 = Number.MAX_SAFE_INTEGER;

    const keypoints = querypoint.maxima? keyframe.maximaPoints: keyframe.minimaPoints;

    for (let k = 0; k < keypoints.length; k++) {
      const keypoint = keypoints[k];

      // check distance threshold
      const d2 = (keypoint.x - mapquerypoint[0]) * (keypoint.x - mapquerypoint[0])
		+ (keypoint.y - mapquerypoint[1]) * (keypoint.y - mapquerypoint[1]);
      if (d2 > dThreshold2) continue;

      const d = hammingCompute({v1: keypoint.descriptors, v2: querypoint.descriptors});
      if (d < bestD1) {
	bestD2 = bestD1;
	bestD1 = d;
	bestIndex = k;
      } else if (d < bestD2) {
	bestD2 = d;
      }
    }

    if (bestIndex !== -1 && (bestD2 === Number.MAX_SAFE_INTEGER || (1.0 * bestD1 / bestD2) < HAMMING_THRESHOLD)) {
      matches2.push({querypoint, keypoint: keypoints[bestIndex]});
    }
  }

  if (debugMode) {
    debugExtra.matches2 = matches2;
  }

  const houghMatches2 = computeHoughMatches({
    keywidth: keyframe.width,
    keyheight: keyframe.height,
    querywidth,
    queryheight,
    matches: matches2,
  });

  if (debugMode) {
    debugExtra.houghMatches2 = houghMatches2;
  }

  const planarH2 = computeHomography({
    srcPoints: houghMatches2.map((m) => [m.keypoint.x, m.keypoint.y]),
    dstPoints: houghMatches2.map((m) => [m.querypoint.x, m.querypoint.y]),
    keyframe,
  });
  const planarInliers2 = planarH2
    ? _findInlierMatches({H: planarH2, matches: houghMatches2, threshold: INLIER_THRESHOLD})
    : [];

  let model2 = planarH2 ? {type: 'planar', H: planarH2} : null;
  let inlierMatches2 = planarInliers2;

  if (cylindrical && planarInliers2.length >= 4 && planarInliers2.length < houghMatches2.length * 0.7) {
    const pose2 = computeCylindricalPose({matches: houghMatches2, keyframe, projectionTransform, targetWidth, seedHomography: planarH2});
    if (pose2) {
      const cylInliers2 = findCylindricalInliers({pose: pose2, matches: houghMatches2, keyframe, projectionTransform, targetWidth, threshold: INLIER_THRESHOLD});
      if (cylInliers2.length > inlierMatches2.length) {
        model2 = {type: 'cylindrical', pose: pose2};
        inlierMatches2 = cylInliers2;
      }
    }
  }

  if (model2 === null) return {debugExtra};
  const H2 = model2.type === 'planar' ? model2.H : model2.pose;

  if (debugMode) {
    debugExtra.inlierMatches2 = inlierMatches2;
  }

  return {H: H2, matches: inlierMatches2, debugExtra};
};

const _query = ({node, keypoints, querypoint, queue, keypointIndexes, numPop}) => {
  if (node.leaf) {
    for (let i = 0; i < node.pointIndexes.length; i++) {
      keypointIndexes.push(node.pointIndexes[i]);
    }
    return;
  }

  const distances = [];
  for (let i = 0; i < node.children.length; i++) {
    const childNode = node.children[i];
    const centerPointIndex = childNode.centerPointIndex;
    const d = hammingCompute({v1: keypoints[centerPointIndex].descriptors, v2: querypoint.descriptors});
    distances.push(d);
  }

  let minD = Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < node.children.length; i++) {
    minD = Math.min(minD, distances[i]);
  }

  for (let i = 0; i < node.children.length; i++) {
    if (distances[i] !== minD) {
      queue.push({node: node.children[i], d: distances[i]});
    }
  }
  for (let i = 0; i < node.children.length; i++) {
    if (distances[i] === minD) {
      _query({node: node.children[i], keypoints, querypoint, queue, keypointIndexes, numPop});
    }
  }

  if (numPop < CLUSTER_MAX_POP && queue.length > 0) {
    const {node, d} = queue.pop();
    numPop += 1;
    _query({node, keypoints, querypoint, queue, keypointIndexes, numPop});
  }
};

const _findInlierMatches = (options) => {
  const {H, matches, threshold} = options;

  const threshold2 = threshold * threshold;

  const goodMatches = [];
  for (let i = 0; i < matches.length; i++) {
    const querypoint = matches[i].querypoint;
    const keypoint = matches[i].keypoint;
    const mp = multiplyPointHomographyInhomogenous([keypoint.x, keypoint.y], H);
    const d2 = (mp[0] - querypoint.x) * (mp[0] - querypoint.x) + (mp[1] - querypoint.y) * (mp[1] - querypoint.y);
    if (d2 <= threshold2) {
      goodMatches.push( matches[i] );
    }
  }
  return goodMatches;
}

export {
  match
}
