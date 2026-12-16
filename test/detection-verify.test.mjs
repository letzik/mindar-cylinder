// Detection-stage verification on synthetic scenes (see harness.mjs).
// RULE: the flat-target control must pass. If it does not, the harness itself
// is broken and the cylinder numbers mean nothing.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {K, KF, W, flatScene, cylScene, runPlanar, homographyInliers} from './harness.mjs';
import {computeCylindricalPose, findInlierMatches} from '../src/image-target/matching/cylindrical-pose.js';
import {setCylinderCalibration} from '../src/image-target/utils/cylindrical.js';

setCylinderCalibration({circumferenceMM: 188.5, targetWidthMM: 181, phaseU: 0.5});

test('flat control: a homography explains every point of a planar scene', () => {
  const {matches, trueN} = flatScene({n: 24, noise: 0.3});
  const H = runPlanar(matches);
  assert.equal(homographyInliers(H, matches), trueN);
});

test('wide wrapped arc: the cylinder model keeps points the homography loses', () => {
  const {matches, trueN} = cylScene({halfArcDeg: 60, n: 24, noise: 0.3, outliers: 6});
  const H = runPlanar(matches);
  const planar = homographyInliers(H, matches);
  const pose = computeCylindricalPose({matches, keyframe: KF, projectionTransform: K, targetWidth: W, seedHomography: null});
  assert.ok(pose, 'no cylinder pose');
  const cyl = findInlierMatches({pose, matches, keyframe: KF, projectionTransform: K, targetWidth: W, threshold: 3}).length;
  assert.ok(cyl >= trueN - 2, `cylinder inliers ${cyl} of ${trueN}`);
  assert.ok(cyl > planar, `cylinder ${cyl} vs planar ${planar}`);
});
