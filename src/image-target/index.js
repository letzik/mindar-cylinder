import {Controller} from './controller.js';
import {setCylinderCalibration, getCylinderCalibration, applyPageOverrides} from './utils/cylindrical.js';
import {Compiler} from './compiler.js';
import {UI} from '../ui/ui.js';

export {
  Controller, 
  Compiler,
  UI,
  setCylinderCalibration,
  getCylinderCalibration,
}

if (!window.MINDAR) {
  window.MINDAR = {};
}

window.MINDAR.IMAGE = {
  Controller, 
  Compiler,
  UI,
  setCylinderCalibration,
  getCylinderCalibration,
};


// Cylinder calibration: window.__mindarCal and URL parameters, see
// utils/cylindrical.js applyPageOverrides(). The A-Frame component applies its
// own attributes later and re-applies these on top.
applyPageOverrides();
