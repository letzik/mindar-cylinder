// Synthetic scenes for checking the cylinder-aware detection verifier.
// RULE: the flat-target control MUST pass. If it does not, the harness is
// broken and no other number in this file means anything.
import {computeHomography} from '../src/image-target/matching/ransacHomography.js';
import * as CP from '../src/image-target/matching/cylindrical-pose.js';
import * as CYL from '../src/image-target/utils/cylindrical.js';

export const K = [[900,0,320],[0,900,240],[0,0,1]];
export const W = 2137;
export const KF = {width:509, height:256, scale:509/W};

export const makePose = (yawDeg, t) => {
  const a = yawDeg*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
  return [[c,0,s,t[0]],[0,1,0,t[1]],[-s,0,c,t[2]]];
};

export const homographyInliers = (H, matches, thresh=3) => {
  if (!H) return 0;
  let n=0;
  for (const m of matches) {
    const d = H[6]*m.keypoint.x + H[7]*m.keypoint.y + H[8];
    if (Math.abs(d) < 1e-12) continue;
    const x = (H[0]*m.keypoint.x + H[1]*m.keypoint.y + H[2])/d;
    const y = (H[3]*m.keypoint.x + H[4]*m.keypoint.y + H[5])/d;
    if (Math.hypot(x-m.querypoint.x, y-m.querypoint.y) <= thresh) n++;
  }
  return n;
};

// FLAT scene: points on the z=0 plane, exactly homography-representable.
export const flatScene = ({n=24, noise=0.3, outliers=0}) => {
  const pose = makePose(20, [-400,-250,3000]);
  const matches=[];
  for (let i=0;i<n;i++){
    const px = 200 + (i%8)*220, py = 150 + Math.floor(i/8)*250;
    const w = {x:px, y:py, z:0};
    const s = CP.projectPoint(pose, K, w); if(!s) continue;
    matches.push({keypoint:{x:px*KF.scale, y:py*KF.scale},
                  querypoint:{x:s.x+(Math.random()-0.5)*noise, y:s.y+(Math.random()-0.5)*noise}});
  }
  const trueN = matches.length;
  for(let i=0;i<outliers;i++) matches.push({keypoint:{x:Math.random()*KF.width,y:Math.random()*KF.height},
                                            querypoint:{x:Math.random()*640,y:Math.random()*480}});
  return {matches, trueN, pose};
};

// CYLINDER scene: points on the wrapped label across a given half-arc.
export const cylScene = ({halfArcDeg=40, n=24, noise=0.3, outliers=0}) => {
  const cal = CYL.getCylinderCalibration();
  const arc = CYL.arcAngleFor(cal.circumferenceMM, cal.targetWidthMM);
  const pose = makePose(20, [-400,-250,3000]);
  const matches=[];
  for (let i=0;i<n;i++){
    const deg = -halfArcDeg + (2*halfArcDeg)*i/(n-1);
    const phi = deg*Math.PI/180;
    const px = (phi/arc + cal.phaseU)*W;
    const py = 150 + (i%6)*130;
    const w = CYL.mapToCylinder(px, py, W);
    const s = CP.projectPoint(pose, K, w); if(!s) continue;
    matches.push({keypoint:{x:px*KF.scale, y:py*KF.scale},
                  querypoint:{x:s.x+(Math.random()-0.5)*noise, y:s.y+(Math.random()-0.5)*noise}});
  }
  const trueN = matches.length;
  for(let i=0;i<outliers;i++) matches.push({keypoint:{x:Math.random()*KF.width,y:Math.random()*KF.height},
                                            querypoint:{x:Math.random()*640,y:Math.random()*480}});
  return {matches, trueN, pose};
};

export const runPlanar = (matches) =>
  computeHomography({srcPoints:matches.map(m=>[m.keypoint.x,m.keypoint.y]),
                     dstPoints:matches.map(m=>[m.querypoint.x,m.querypoint.y]), keyframe:KF});
