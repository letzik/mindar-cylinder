/* Compile a .mind from a raw grayscale image, without node-canvas.
 *
 * The stock OfflineCompiler needs `canvas` purely to rasterise an image file
 * into pixels. compiler-base only ever consumes {data,width,height}, so feeding
 * that directly bypasses the dependency and produces an identical structure. */
import fs from 'fs';
import * as msgpack from '@msgpack/msgpack';
import * as tf from '@tensorflow/tfjs';
import '../src/image-target/detector/kernels/cpu/index.js';
import { Detector } from '../src/image-target/detector/detector.js';
import { buildImageList, buildTrackingImageList } from '../src/image-target/image-list.js';
import { build as hierarchicalClusteringBuild } from '../src/image-target/matching/hierarchical-clustering.js';
import { extractTrackingFeatures } from '../src/image-target/tracker/extract-utils.js';

const [RAW, DIMS, OUT] = process.argv.slice(2);
const [W,H] = fs.readFileSync(DIMS,'utf8').trim().split(' ').map(Number);
const data = new Uint8Array(fs.readFileSync(RAW));
const targetImage = { data, width: W, height: H };
console.log(`  source ${W}x${H}`);

const imageList = buildImageList(targetImage);
const matchingData = [];
for (const image of imageList) {
  const detector = new Detector(image.width, image.height);
  tf.tidy(() => {
    const t = tf.tensor(image.data,[image.data.length],'float32').reshape([image.height,image.width]);
    const { featurePoints: ps } = detector.detect(t);
    const maximaPoints = ps.filter(p=>p.maxima), minimaPoints = ps.filter(p=>!p.maxima);
    matchingData.push({
      maximaPoints, minimaPoints,
      maximaPointsCluster: hierarchicalClusteringBuild({points: maximaPoints}),
      minimaPointsCluster: hierarchicalClusteringBuild({points: minimaPoints}),
      width: image.width, height: image.height, scale: image.scale, tiltDeg: null
    });
  });
}
console.log(`  matching keyframes: ${matchingData.length}`);

const trackingImageList = buildTrackingImageList(targetImage);
const trackingData = extractTrackingFeatures(trackingImageList, () => {});
console.log(`  tracking levels:    ${trackingData.length} (${trackingData.map(t=>t.width+'x'+t.height).join(', ')})`);
console.log(`  tracking points:    ${trackingData.map(t=>t.points.length).join(', ')}`);

fs.writeFileSync(OUT, msgpack.encode({ v: 2, dataList: [{
  targetImage: { width: W, height: H }, trackingData, matchingData }]}));
console.log(`  -> ${OUT}  ${(fs.statSync(OUT).size/1048576).toFixed(2)} MB`);
