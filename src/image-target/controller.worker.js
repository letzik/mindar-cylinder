import { Matcher } from './matching/matcher.js';
import { Estimator } from './estimation/estimator.js';
import {setCylinderCalibration} from './utils/cylindrical.js';

let projectionTransform = null;
let matchingDataList = null;
let debugMode = false;
let matcher = null;
let estimator = null;

onmessage = (msg) => {
  const { data } = msg;

  switch (data.type) {
    case "setup":
      setCylinderCalibration(data.calibration);
      projectionTransform = data.projectionTransform;
      matchingDataList = data.matchingDataList;
      debugMode = data.debugMode;
      matcher = new Matcher(data.inputWidth, data.inputHeight, debugMode, data.projectionTransform);
      estimator = new Estimator(data.projectionTransform);
      break;

    case "match":
      const interestedTargetIndexes = data.targetIndexes;

      let matchedTargetIndex = -1;
      let matchedModelViewTransform = null;
      let matchedDebugExtra = null;
      // Where a detection attempt ended, for debug overlays.
      let detStage = 'nomatch', detMatches = 0;

      for (let i = 0; i < interestedTargetIndexes.length; i++) {
        const matchingIndex = interestedTargetIndexes[i];

        const { keyframeIndex, screenCoords, worldCoords, debugExtra } = matcher.matchDetection(matchingDataList[matchingIndex], data.featurePoints, data.tiltHintDeg);
        matchedDebugExtra = debugExtra;

        if (keyframeIndex !== -1) {
          detStage = 'nopose'; detMatches = worldCoords.length;
          const modelViewTransform = estimator.estimate({ screenCoords, worldCoords, gravity: data.gravity || null });

          if (modelViewTransform) {
            detStage = 'ok';
            matchedTargetIndex = matchingIndex;
            matchedModelViewTransform = modelViewTransform;
          }
          break;
        }
      }

      postMessage({
        type: 'matchDone',
        targetIndex: matchedTargetIndex,
        modelViewTransform: matchedModelViewTransform,
        debugExtra: matchedDebugExtra,
        detStage, detMatches
      });
      break;

    case 'trackUpdate':
      const { modelViewTransform, worldCoords, screenCoords, tiltDeg, gravity } = data;
      const finalModelViewTransform = estimator.refineEstimate({ initialModelViewTransform: modelViewTransform, worldCoords, screenCoords, tiltDeg, gravity: gravity || null });
      postMessage({
        type: 'trackUpdateDone',
        modelViewTransform: finalModelViewTransform,
      });
      break;

    case "dispose":
      close();
      break;

    default:
      throw new Error(`Invalid message type '${data.type}'`);
  }
};

