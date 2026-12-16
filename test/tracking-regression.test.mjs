import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Worker} from 'node:worker_threads';
import {estimate, estimatePnP} from '../src/image-target/estimation/estimate.js';
import {estimate as estimateUpstream} from './upstream/estimate.js';
import {computeCylindricalPose, projectPoint} from '../src/image-target/matching/cylindrical-pose.js';
import {mapToCylinder, setCylinderCalibration} from '../src/image-target/utils/cylindrical.js';
import {solveHomography} from '../src/image-target/utils/homography.js';

const K = [[900, 0, 320], [0, 900, 240], [0, 0, 1]];
// A cropped target: 125 mm of label on a 61.4 mm bottle, phi=0 slightly right of centre.
const crop = {circumferenceMM: 193, targetWidthMM: 125, phaseU: 0.53};

test('flat-target pose is identical to upstream', () => {
  const worldCoords = [], screenCoords = [];
  const pose = [[1, 0, 0, -300], [0, 1, 0, -200], [0, 0, 1, 3000]];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 8; col++) {
    const w = {x: col * 150, y: row * 200, z: 0};
    worldCoords.push(w);
    screenCoords.push(projectPoint(pose, K, w));
  }
  const args = {worldCoords, screenCoords, projectionTransform: K};
  assert.deepEqual(estimate(args), estimateUpstream(args));
});

test('worker setup receives crop calibration, including subsequent target loads', async () => {
  const workerURL = new URL('../src/image-target/controller.worker.js', import.meta.url).href;
  const calURL = new URL('../src/image-target/utils/cylindrical.js', import.meta.url).href;
  const worker = new Worker(`
    const {parentPort} = require('node:worker_threads');
    (async () => {
      globalThis.onmessage = null;
      globalThis.postMessage = (data) => parentPort.postMessage(data);
      await import(${JSON.stringify(workerURL)});
      const {getCylinderCalibration} = await import(${JSON.stringify(calURL)});
      parentPort.on('message', data => {
        globalThis.onmessage({data});
        parentPort.postMessage(getCylinderCalibration());
      });
    })().catch(error => { throw error; });
  `, {eval: true});
  try {
    for (const calibration of [crop, {...crop, circumferenceMM: 200, phaseU: 0.45}]) {
      const received = new Promise((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
      });
      worker.postMessage({type: 'setup', inputWidth: 640, inputHeight: 480,
        projectionTransform: K, matchingDataList: [], calibration});
      const actual = await received;
      for (const [key, value] of Object.entries(calibration)) assert.equal(actual[key], value, key);
    }
  } finally {
    await worker.terminate();
  }
});

function scene(yawDeg = 20) {
  setCylinderCalibration(crop);
  const a = yawDeg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const pose = [[c, 0, s, -700], [0, 1, 0, -350], [-s, 0, c, 4000]];
  const worldCoords = [], screenCoords = [], matches = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 7; col++) {
      const x = 460 + col * 80, y = 100 + row * 170;
      const w = mapToCylinder(x, y, 1470);
      const p = projectPoint(pose, K, w);
      worldCoords.push(w);
      screenCoords.push(p);
      matches.push({keypoint: {x: x - 0.5, y: y - 0.5}, querypoint: p});
    }
  }
  return {worldCoords, screenCoords, matches};
}

test('seeded cylinder fit uses all seed points without random sampling', () => {
  const {matches} = scene();
  const seedHomography = solveHomography(matches.map(m => [m.keypoint.x, m.keypoint.y]),
    matches.map(m => [m.querypoint.x, m.querypoint.y]));
  const random = Math.random;
  Math.random = () => { throw new Error('unexpected random sampling'); };
  try {
    const pose = computeCylindricalPose({matches, keyframe: {scale: 1},
      projectionTransform: K, targetWidth: 1470,
      seedHomography});
    // Use the public direct-fit API as well, with a full, non-degenerate seed.
    const {worldCoords, screenCoords} = scene();
    const direct = estimatePnP({worldCoords, screenCoords, projectionTransform: K,
      opts: {ransacIters: 0}});
    assert.ok(direct, 'direct fit rejected clean curved correspondences');
    assert.ok(pose, 'seed-and-grow fit rejected clean curved correspondences');
    for (let i = 0; i < worldCoords.length; i++) {
      const p = projectPoint(pose, K, worldCoords[i]);
      assert.ok(Math.hypot(p.x - screenCoords[i].x, p.y - screenCoords[i].y) < 1e-5);
    }
  } finally {
    Math.random = random;
  }
});

test('direct fit recovers calibrated cylinder pose across viewing angles', () => {
  for (const yaw of [-40, -20, 0, 20, 40]) {
    const {worldCoords, screenCoords} = scene(yaw);
    const pose = estimatePnP({worldCoords, screenCoords, projectionTransform: K,
      opts: {ransacIters: 0}});
    assert.ok(pose, `no pose at ${yaw} degrees`);
    const errors = worldCoords.map((w, i) => {
      const p = projectPoint(pose, K, w);
      return Math.hypot(p.x - screenCoords[i].x, p.y - screenCoords[i].y);
    });
    assert.ok(Math.max(...errors) < 1e-5, `reprojection error at ${yaw} degrees`);
  }
});
