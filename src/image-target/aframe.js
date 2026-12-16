import {Controller, UI} from './index.js';
import {setCylinderCalibration, applyPageOverrides} from './utils/cylindrical.js';

const needsDOMRefresh=document.readyState === 'complete'||document.readyState=='interactive';
AFRAME.registerSystem('mindar-image-system', {
  container: null,
  video: null,
  processingImage: false,

  init: function() {
    this.anchorEntities = [];
  },

  tick: function() {
  },

  setup: function({imageTargetSrc, maxTrack, showStats, uiLoading, uiScanning, uiError, missTolerance, warmupTolerance, warmupJitter, filterMinCF, filterBeta}) {
    this.imageTargetSrc = imageTargetSrc;
    this.maxTrack = maxTrack;
    this.filterMinCF = filterMinCF;
    this.filterBeta = filterBeta;
    this.missTolerance = missTolerance;
    this.warmupTolerance = warmupTolerance;
    this.warmupJitter = warmupJitter;
    this.showStats = showStats;
    this.ui = new UI({uiLoading, uiScanning, uiError});
  },

  registerAnchor: function(el, targetIndex) {
    this.anchorEntities.push({el: el, targetIndex: targetIndex});
  },

  start: function() {
    this.container = this.el.sceneEl.parentNode;

    if (this.showStats) {
      this.mainStats = new Stats();
      this.mainStats.showPanel( 0 ); // 0: fps, 1: ms, 2: mb, 3+: custom
      this.mainStats.domElement.style.cssText = 'position:absolute;top:0px;left:0px;z-index:999';
      this.container.appendChild(this.mainStats.domElement);
    }

    this.ui.showLoading();
    this._startVideo();
  },

  switchTarget: function(targetIndex) {
    this.controller.interestedTargetIndex = targetIndex;
  },

  stop: function() {
    this.pause();
    const tracks = this.video.srcObject.getTracks();
    tracks.forEach(function(track) {
      track.stop();
    });
    this.video.remove();
    this.controller.dispose();
  },

  pause: function(keepVideo=false) {
    if (!keepVideo) {
      this.video.pause();
    }
    this.controller.stopProcessVideo();
  },

  unpause: function() {
    this.video.play();
    this.controller.processVideo(this.video);
  },

  _startVideo: function() {
    this.video = document.createElement('video');

    this.video.setAttribute('autoplay', '');
    this.video.setAttribute('muted', '');
    this.video.setAttribute('playsinline', '');
    this.video.style.position = 'absolute'
    this.video.style.top = '0px'
    this.video.style.left = '0px'
    this.video.style.zIndex = '-2'
    this.container.appendChild(this.video);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      // TODO: show unsupported error
      this.el.emit("arError", {error: 'VIDEO_FAIL'});
      this.ui.showCompatibility();
      return;
    }

    // Camera choice lives in the tracker rather than in a getUserMedia patch in
    // the page, because a page-level patch is not guaranteed to run first.
    //  - ask for 1280x720: on a test set of label photos, 720p detected 68/81
    //    stills against 54/81 at 360x640. The `cameraWidth` option (or
    //    window.__mindarCamWidth) overrides it; 0 = browser default.
    //  - avoid iOS virtual multi-lens cameras, which swap lenses by themselves
    //    and drop the track (see _pickCamera).
    const want = typeof window.__mindarCamWidth === 'number' ? window.__mindarCamWidth : 1280;
    const video = {facingMode: 'environment'};
    if (want > 0) { video.width = {ideal: want}; video.height = {ideal: Math.round(want * 9 / 16)}; }
    navigator.mediaDevices.getUserMedia({audio: false, video})
    .then((stream) => this._pickCamera(stream, video))
    .then((stream) => {
      try {
        const t = stream.getVideoTracks()[0];
        window.__camSettings = t && t.getSettings ? t.getSettings() : {};
        if (typeof window.__mindarOnStream === 'function') window.__mindarOnStream(stream);
      } catch (e) { console.warn('[camera] onStream hook failed', e); }
      this.video.addEventListener( 'loadedmetadata', () => {
        //console.log("video ready...", this.video);
        this.video.setAttribute('width', this.video.videoWidth);
        this.video.setAttribute('height', this.video.videoHeight);
        this._startAR();
      });
      this.video.srcObject = stream;
    }).catch((err) => {
      console.log("getUserMedia error", err);
      this.el.emit("arError", {error: 'VIDEO_FAIL'});
    });
  },

  // iOS exposes, besides the physical lenses, VIRTUAL cameras ("Back Dual Wide
  // Camera", "Back Triple Camera") that switch lenses on their own -- to the
  // ultra-wide when close -- and facingMode:'environment' can return one
  // (WebKit bugs 262416, 253186). Device labels follow the phone's language,
  // so no keyword list. Rule instead: the physical wide camera's label is a
  // strict word-subset of the virtual one's ("Back Camera" in "Back Triple
  // Camera", and the same in any language). If another video input's label is such a subset
  // of the label we got, reopen on the smallest one. Android Chrome labels
  // ("camera2 0, facing back") never nest, so nothing changes there.
  // window.__mindarCamParam: 'off' | '<index>' | '<label text>' overrides.
  _pickCamera: function(stream, video) {
    const md = navigator.mediaDevices;
    const track = stream.getVideoTracks()[0];
    const info = window.__camInfo = {label: track ? track.label : '', list: [], switched: false, why: ''};
    const param = window.__mindarCamParam;
    if (param === 'off' || !track || !md.enumerateDevices) { info.why = 'off'; return Promise.resolve(stream); }
    const words = (l) => (l || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return md.enumerateDevices().then((devs) => {
      const vids = devs.filter((d) => d.kind === 'videoinput');
      info.list = vids.map((d) => d.label || '?');
      let target = null;
      if (param !== undefined && param !== null && param !== '') {
        if (/^\d+$/.test(param)) target = vids[parseInt(param, 10)] || null;
        else target = vids.find((d) => d.label.toLowerCase().indexOf(String(param).toLowerCase()) !== -1) || null;
        info.why = target ? 'param' : 'param-miss';
      } else {
        const cur = new Set(words(track.label));
        let best = null;
        for (const d of vids) {
          const w = words(d.label);
          if (w.length < 2 || w.length >= cur.size) continue;
          if (!w.every((x) => cur.has(x))) continue;
          if (!best || w.length < words(best.label).length) best = d;
        }
        target = best;
        info.why = target ? 'subset' : 'kept';
      }
      const curId = track.getSettings ? track.getSettings().deviceId : null;
      if (!target || target.deviceId === curId) return stream;
      stream.getTracks().forEach((t) => t.stop());
      const v2 = Object.assign({}, video, {deviceId: {exact: target.deviceId}});
      delete v2.facingMode;
      return md.getUserMedia({audio: false, video: v2}).then((s2) => {
        const t2 = s2.getVideoTracks()[0];
        info.label = t2 ? t2.label : target.label;
        info.switched = true;
        return s2;
      }, (e) => {
        console.warn('[camera] switch failed, reopening default', e);
        info.why += ' FAILED';
        return md.getUserMedia({audio: false, video});
      });
    }, () => { info.why = 'enum-failed'; return stream; });
  },

  _startAR: async function() {
    const video = this.video;
    const container = this.container;

    this.controller = new Controller({
      inputWidth: video.videoWidth,
      inputHeight: video.videoHeight,
      maxTrack: this.maxTrack, 
      filterMinCF: this.filterMinCF,
      filterBeta: this.filterBeta,
      missTolerance: this.missTolerance,
      warmupTolerance: this.warmupTolerance,
      warmupJitter: this.warmupJitter,
      // Opt-in only. Debug capture is genuinely expensive (arraySync() on GPU
      // tensors every frame measurably degraded tracking when it ran
      // unconditionally), so it is gated behind `debug: true` or ?debug=1.
      debugMode: !!this.debugMode || (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1'),
      onUpdate: (data) => {
	if (data.type === 'processDone') {
	  if (this.mainStats) this.mainStats.update();
	}
	else if (data.type === 'trackingDebug') {
	  window.__mindarDebug = window.__mindarDebug || [];
	  // Forward the whole payload: a hand-picked field list silently drops
	  // counters (poseRej/refitNull/trkThin) that debug overlays rely on.
	  window.__mindarDebug.push(Object.assign({ts: Date.now()}, data));
	  if (window.__mindarDebug.length > 400) window.__mindarDebug.shift();
	}
	else if (data.type === 'matchDebug') {
	  window.__mindarMatchDebug = window.__mindarMatchDebug || [];
	  window.__mindarMatchDebug.push({ts: Date.now(), targetIndex: data.targetIndex, keyframeIndex: data.keyframeIndex, cylW: data.cylW});
	  if (window.__mindarMatchDebug.length > 20) window.__mindarMatchDebug.shift();
	}
	else if (data.type === 'updateMatrix') {
	  const {targetIndex, worldMatrix} = data;

	  for (let i = 0; i < this.anchorEntities.length; i++) {
	    if (this.anchorEntities[i].targetIndex === targetIndex) {
	      this.anchorEntities[i].el.updateWorldMatrix(worldMatrix, );
	    }
    }

    let isAnyVisible = this.anchorEntities.reduce((acc, entity) => {
      return acc || entity.el.el.object3D.visible;
    }, false);
    if (isAnyVisible) {
      this.ui.hideScanning();
    } else {
      this.ui.showScanning();
    }
	}
      }
    });

    this._resize();
    window.addEventListener('resize', this._resize.bind(this));

    const {dimensions: imageTargetDimensions} = await this.controller.addImageTargets(this.imageTargetSrc);

    for (let i = 0; i < this.anchorEntities.length; i++) {
      const {el, targetIndex} = this.anchorEntities[i];
      if (targetIndex < imageTargetDimensions.length) {
        el.setupMarker(imageTargetDimensions[targetIndex]);
      }
    }

    await this.controller.dummyRun(this.video);
    this.el.emit("arReady");
    this.ui.hideLoading();
    this.ui.showScanning();

    this.controller.processVideo(this.video);
  },

  _resize: function() {
    const video = this.video;
    const container = this.container;

    let vw, vh; // display css width, height
    const videoRatio = video.videoWidth / video.videoHeight;
    const containerRatio = container.clientWidth / container.clientHeight;
    if (videoRatio > containerRatio) {
      vh = container.clientHeight;
      vw = vh * videoRatio;
    } else {
      vw = container.clientWidth;
      vh = vw / videoRatio;
    }

    const proj = this.controller.getProjectionMatrix();
    const fov = 2 * Math.atan(1/proj[5] / vh * container.clientHeight ) * 180 / Math.PI; // vertical fov
    const near = proj[14] / (proj[10] - 1.0);
    const far = proj[14] / (proj[10] + 1.0);
    const ratio = proj[5] / proj[0]; // (r-l) / (t-b)
    //console.log("loaded proj: ", proj, ". fov: ", fov, ". near: ", near, ". far: ", far, ". ratio: ", ratio);
    const newAspect = container.clientWidth / container.clientHeight;
    const cameraEle = container.getElementsByTagName("a-camera")[0];
    const camera = cameraEle.getObject3D('camera');
    camera.fov = fov;
    camera.aspect = newAspect;
    camera.near = near;
    camera.far = far;
    camera.updateProjectionMatrix();
    //const newCam = new AFRAME.THREE.PerspectiveCamera(fov, newRatio, near, far);
    //camera.getObject3D('camera').projectionMatrix = newCam.projectionMatrix;

    this.video.style.top = (-(vh - container.clientHeight) / 2) + "px";
    this.video.style.left = (-(vw - container.clientWidth) / 2) + "px";
    this.video.style.width = vw + "px";
    this.video.style.height = vh + "px";
  }
});

AFRAME.registerComponent('mindar-image', {
  dependencies: ['mindar-image-system'],

  schema: {
    imageTargetSrc: {type: 'string'},
    maxTrack: {type: 'int', default: 1},
    filterMinCF: {type: 'number', default: -1},
    filterBeta: {type: 'number', default: -1},
    missTolerance: {type: 'int', default: -1},
    warmupTolerance: {type: 'int', default: -1},
    warmupJitter: {type: 'number', default: -1},
    showStats: {type: 'boolean', default: false},
    autoStart: {type: 'boolean', default: true},
    uiLoading: {type: 'string', default: 'yes'},
    uiScanning: {type: 'string', default: 'yes'},
    uiError: {type: 'string', default: 'yes'},
    // Cylinder calibration in millimetres (see utils/cylindrical.js). -1 = keep
    // the current value (window.__mindarCal or the built-in default). URL
    // parameters ?circumference=&labelwidth=&phase= still win, for tuning.
    circumference: {type: 'number', default: -1},
    targetWidth: {type: 'number', default: -1},
    phase: {type: 'number', default: -1},
    // Requested camera width in pixels (height follows 16:9). 0 = browser
    // default. -1 = 1280 unless window.__mindarCamWidth says otherwise.
    cameraWidth: {type: 'int', default: -1},
    // Collect per-frame tracking diagnostics (window.__mindarDebug). Costs
    // frame time; ?debug=1 in the URL turns it on as well.
    debug: {type: 'boolean', default: false},
  },

  init: function() {
    const arSystem = this.el.sceneEl.systems['mindar-image-system'];
    const cal = {};
    if (this.data.circumference > 0) cal.circumferenceMM = this.data.circumference;
    if (this.data.targetWidth > 0) cal.targetWidthMM = this.data.targetWidth;
    if (this.data.phase >= 0) cal.phaseU = this.data.phase;
    setCylinderCalibration(cal);
    applyPageOverrides();
    if (this.data.cameraWidth >= 0) window.__mindarCamWidth = this.data.cameraWidth;
    if (this.data.debug) arSystem.debugMode = true;

    arSystem.setup({
      imageTargetSrc: this.data.imageTargetSrc, 
      maxTrack: this.data.maxTrack,
      filterMinCF: this.data.filterMinCF === -1? null: this.data.filterMinCF,
      filterBeta: this.data.filterBeta === -1? null: this.data.filterBeta,
      missTolerance: this.data.missTolerance === -1? null: this.data.missTolerance,
      warmupTolerance: this.data.warmupTolerance === -1? null: this.data.warmupTolerance,
      warmupJitter: this.data.warmupJitter === -1? null: this.data.warmupJitter,
      showStats: this.data.showStats,
      uiLoading: this.data.uiLoading,
      uiScanning: this.data.uiScanning,
      uiError: this.data.uiError,
    });
    if (this.data.autoStart) {
      this.el.sceneEl.addEventListener('renderstart', () => {
        arSystem.start();
      });
    }
  },  
  remove: function () {
    const arSystem = this.el.sceneEl.systems['mindar-image-system'];
    arSystem.stop();
  }
});

AFRAME.registerComponent('mindar-image-target', {
  dependencies: ['mindar-image-system'],

  schema: {
    targetIndex: {type: 'number'},
  },

  postMatrix: null, // rescale the anchor to make width of 1 unit = physical width of card

  init: function() {
    const arSystem = this.el.sceneEl.systems['mindar-image-system'];
    arSystem.registerAnchor(this, this.data.targetIndex);

    this.invisibleMatrix = new AFRAME.THREE.Matrix4().set(0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0);

    const root = this.el.object3D;
    root.visible = false;
    root.matrixAutoUpdate = false;

    root.matrix = this.invisibleMatrix;
  },

  setupMarker([markerWidth, markerHeight]) {
    const position = new AFRAME.THREE.Vector3();
    const quaternion = new AFRAME.THREE.Quaternion();
    const scale = new AFRAME.THREE.Vector3();
    position.x = markerWidth / 2;
    position.y = markerWidth / 2 + (markerHeight - markerWidth) / 2;
    scale.x = markerWidth;
    scale.y = markerWidth;
    scale.z = markerWidth;
    this.postMatrix = new AFRAME.THREE.Matrix4();
    this.postMatrix.compose(position, quaternion, scale);
  },

  updateWorldMatrix(worldMatrix) {
    this.el.emit("targetUpdate");
    // Found/lost from the TRACKER's own state, not from object3D.visible.
    // Upstream inferred "found" from the anchor being hidden, but a page may
    // deliberately keep the anchor visible through a short dropout (see the
    // gyro-hold component). A re-acquisition during that hold then never
    // emitted targetFound, so the held pose kept overriding the live one.
    const found = worldMatrix !== null;
    if (found && !this._found) {
      this._found = true;
      this.el.emit("targetFound");
    } else if (!found && this._found) {
      this._found = false;
      this.el.emit("targetLost");
    }

    this.el.object3D.visible = worldMatrix !== null;
    if (worldMatrix === null) {
      this.el.object3D.matrix = this.invisibleMatrix;
      return;
    }
    var m = new AFRAME.THREE.Matrix4();
    m.elements = worldMatrix;
    m.multiply(this.postMatrix);
    this.el.object3D.matrix = m;
  }
});
/*
This is a hack.
If the user's browser has cached A-Frame,
then A-Frame will process the webpage *before* the system and components get registered.
Resulting in a blank page. This happens because module loading is deferred. 
*/
/* if(needsDOMRefresh){
  console.log("mindar-face-aframe::Refreshing DOM...")
  document.body.innerHTML=document.body.innerHTML;
} */
