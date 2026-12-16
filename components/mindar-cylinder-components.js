/*!
 * mindar-cylinder components -- A-Frame helpers for content anchored to a
 * label wrapped around a bottle or can. MIT License.
 *
 * Load after A-Frame and the mindar-image-aframe bundle:
 *
 *   <script src="mindar-image-aframe.prod.js"></script>
 *   <script src="mindar-cylinder-components.js"></script>
 *
 * Components
 *   cylinder-space     bottle frame in millimetres (origin on the axis, at the base)
 *   cylinder-occluder  invisible depth mask shaped like the bottle
 *   fit-height         scale a glTF model to a height in mm, feet on y = 0
 *   gyro-hold          keep the anchor for a moment after tracking is lost
 *   ar-narration       audio that plays while the target is visible and drives
 *                      the animation clock (with a Web Audio fallback for iOS)
 *   tap-to-open        tap the content to leave AR and open a URL
 *   blob-shadow        soft contact shadow on the bottle's base plane
 *   env-lighting       procedural studio reflections for PBR metals
 *   debug-hud          on-screen tracking diagnostics (put on <a-scene>)
 *
 * Helper
 *   MINDARC.unlock()   call inside the click handler that starts AR: unlocks
 *                      audio on iOS and asks for motion-sensor permission.
 */
(function () {
  'use strict';
  if (typeof AFRAME === 'undefined') throw new Error('mindar-cylinder-components: load A-Frame first');
  var THREE = AFRAME.THREE;
  var MINDARC = window.MINDARC = window.MINDARC || {};

  /* ------------------------------------------------------------------ */
  /* Calibration                                                         */
  /* ------------------------------------------------------------------ */

  // The tracker's live cylinder calibration (mm). One anchor unit inside a
  // mindar-image-target equals targetWidthMM: MindAR bakes the compiled
  // target's pixel width in as the anchor scale.
  function calibration() {
    var api = window.MINDAR && window.MINDAR.IMAGE && window.MINDAR.IMAGE.getCylinderCalibration;
    var c = api ? api() : window.__mindarCalibration;
    return c || {circumferenceMM: 188.5, targetWidthMM: 120, phaseU: 0.5};
  }
  MINDARC.calibration = calibration;

  function radiusMM(cal) { return cal.circumferenceMM / (2 * Math.PI); }

  /* ------------------------------------------------------------------ */
  /* cylinder-space                                                      */
  /* ------------------------------------------------------------------ */

  /* Re-expresses the anchor frame as a bottle frame in MILLIMETRES:
   *   origin  on the bottle axis, at the base plane (where it stands)
   *   +Y      up the bottle axis
   *   +Z      out through the label column at phi = 0 (the `phase` column)
   *   +X      to the right when you face that column
   * Place children in mm; rotate a child about Y to move it round the bottle.
   *
   * The anchor's own origin sits ON THE LABEL SURFACE at the phase column, at
   * the compiled target's vertical centre. So the only extra fact needed is how
   * high that centre is above the base: `targetCenterHeight`.
   *
   * Calibration can change after init (attributes, URL parameters), so the
   * transform is re-derived whenever it differs from the last one applied. */
  AFRAME.registerComponent('cylinder-space', {
    schema: {
      targetCenterHeight: {type: 'number', default: 60}  // mm above the base
    },
    init: function () { this._key = ''; this.apply(); },
    update: function () { this._key = ''; this.apply(); },
    tick: function () { this.apply(); },
    apply: function () {
      var cal = calibration();
      var key = cal.circumferenceMM + '|' + cal.targetWidthMM + '|' + this.data.targetCenterHeight;
      if (key === this._key) return;
      this._key = key;
      var u = 1 / cal.targetWidthMM;                 // anchor units per mm
      var o = this.el.object3D;
      o.scale.setScalar(u);
      o.position.set(0, -this.data.targetCenterHeight * u, -radiusMM(cal) * u);
      this.el.emit('cylinder-space-changed', {calibration: cal, unitsPerMM: u}, false);
    }
  });

  /* ------------------------------------------------------------------ */
  /* cylinder-occluder                                                   */
  /* ------------------------------------------------------------------ */

  /* Depth-only lathe shaped like the real bottle, so content that passes
   * behind it is hidden by the bottle in the camera image. Use inside
   * cylinder-space (millimetres, base at y = 0).
   *
   * profile: "h r, h r, ..." pairs in mm from the base up, e.g. a longneck
   *          "0 30.5, 115 30.5, 150 17, 175 16, 205 12, 224 12".
   *          Empty = a plain cylinder of the calibrated radius, `height` tall.
   * debug:   show it as translucent green to check the fit; never in
   *          production (a visible mask defeats the purpose). */
  function parseProfile(str) {
    if (!str) return null;
    var pts = str.split(',').map(function (p) {
      var a = p.trim().split(/\s+/).map(parseFloat);
      return a.length >= 2 && isFinite(a[0]) && isFinite(a[1]) ? a : null;
    }).filter(Boolean);
    return pts.length >= 2 ? pts : null;
  }
  MINDARC.parseProfile = parseProfile;

  AFRAME.registerComponent('cylinder-occluder', {
    schema: {
      profile: {type: 'string', default: ''},
      height: {type: 'number', default: 200},
      radius: {type: 'number', default: 0},       // 0 = calibrated radius (cylinder only)
      segments: {type: 'int', default: 40},
      debug: {type: 'boolean', default: false}
    },
    update: function () {
      var d = this.data;
      var pts = parseProfile(d.profile);
      if (!pts) {
        var r = d.radius || radiusMM(calibration());
        pts = [[0, r], [d.height, r]];
      }
      // Close the solid at both ends so the mask has a top and a bottom.
      var v = [new THREE.Vector2(0.001, pts[0][0])];
      pts.forEach(function (p) { v.push(new THREE.Vector2(p[1], p[0])); });
      v.push(new THREE.Vector2(0.001, pts[pts.length - 1][0]));
      var geo = new THREE.LatheGeometry(v, d.segments);
      var mat = new THREE.MeshBasicMaterial();
      if (d.debug) {
        mat.color = new THREE.Color(0x00ff88);
        mat.transparent = true; mat.opacity = 0.35;
        mat.side = THREE.DoubleSide; mat.depthWrite = false;
      } else {
        mat.colorWrite = false;     // draw nothing ...
        mat.depthWrite = true;      // ... but hide whatever is behind it
      }
      var mesh = new THREE.Mesh(geo, mat);
      if (!d.debug) mesh.renderOrder = -1;          // before the content
      if (this.mesh) { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
      this.mesh = mesh;
      this.el.setObject3D('mesh', mesh);
    },
    remove: function () {
      if (this.mesh) { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
      this.el.removeObject3D('mesh');
    }
  });

  /* ------------------------------------------------------------------ */
  /* fit-height                                                          */
  /* ------------------------------------------------------------------ */

  /* Scale a gltf-model to `height` (parent units, i.e. mm inside
   * cylinder-space) and stand it on y = 0, centred on x/z = 0 unless
   * center: false. Measures posed bounds, so skinned models work too.
   * Leave height at 0 to keep the model's own size and only re-centre. */
  AFRAME.registerComponent('fit-height', {
    schema: {
      height: {type: 'number', default: 0},
      center: {type: 'boolean', default: true}
    },
    init: function () {
      this.apply = this.apply.bind(this);
      this.el.addEventListener('model-loaded', this.apply);
    },
    update: function () { if (this.el.getObject3D('mesh')) this.apply(); },
    remove: function () { this.el.removeEventListener('model-loaded', this.apply); },
    apply: function () {
      var obj = this.el.getObject3D('mesh');
      if (!obj) return;
      var g = this.el.object3D;
      g.scale.set(1, 1, 1); g.position.set(0, 0, 0);
      obj.traverse(function (n) { if (n.isSkinnedMesh) n.frustumCulled = false; });
      var box = measureLocal(obj, g);
      if (!box) return;
      var h = box.max.y - box.min.y;
      if (!(h > 1e-9)) return;
      var s = this.data.height > 0 ? this.data.height / h : 1;
      g.scale.setScalar(s);
      g.position.set(
        this.data.center ? -(box.min.x + box.max.x) / 2 * s : 0,
        -box.min.y * s,
        this.data.center ? -(box.min.z + box.max.z) / 2 * s : 0);
      this.el.emit('fit-height-applied', {scale: s, height: h * s}, false);
    }
  });

  // Posed bounds of `obj` in the local frame of `frame`. MindAR keeps the
  // anchor at an all-zero matrix while the target is not tracked, which makes
  // every world-space bound NaN, so measure with any such matrix temporarily
  // replaced by identity and put the original object back by reference.
  function measureLocal(obj, frame) {
    var patched = [];
    for (var n = frame; n; n = n.parent) {
      if (n.matrix && n.matrix.elements[15] === 0) { patched.push([n, n.matrix]); n.matrix = new THREE.Matrix4(); }
    }
    var top = frame; while (top.parent) top = top.parent;
    var box = new THREE.Box3(), inv = new THREE.Matrix4();
    try {
      top.updateMatrixWorld(true);
      box.setFromObject(obj, true);
      inv.copy(frame.matrixWorld).invert();
      box.applyMatrix4(inv);
    } finally {
      patched.forEach(function (p) { p[0].matrix = p[1]; });
      top.updateMatrixWorld(true);
    }
    return isFinite(box.min.x) && !box.isEmpty() ? box : null;
  }
  MINDARC.measureLocal = measureLocal;

  /* ------------------------------------------------------------------ */
  /* gyro-hold                                                           */
  /* ------------------------------------------------------------------ */

  /* Put on the mindar-image-target entity.
   *
   * 1. HOLD. MindAR has no world tracking: when the label leaves the view the
   *    content vanishes. For a short time after a loss this drives the anchor
   *    from the device's orientation instead: the A-Frame camera never moves,
   *    so the anchor matrix IS the camera-space pose of the target, and if the
   *    phone rotates by R a world-fixed point moves by R^-1 in camera space:
   *        p_now = (R_now^-1 R_lost) p_lost
   *    Orientation only -- translation is invisible to a gyroscope, so the
   *    budget (maxDeg, maxMs) is deliberately short. After it the anchor is
   *    hidden and `gyrohold-end` is emitted.
   * 2. GRAVITY. Bottles stand upright. The component hands world-up to the
   *    tracker (upright pose solve) and rejects candidate poses whose bottle
   *    axis is more than gravMaxDeg from vertical (a model shown lying on its
   *    side is a wrong solve by construction). Fails open: if it never accepts
   *    a pose, the guard switches itself off (unusual sensor frame).
   *
   * iOS needs motion permission from a user gesture: call MINDARC.unlock()
   * in your Start button's click handler.
   * URL: ?gyro=0 disables the hold, ?gravlock=0 the upright solve,
   *      ?gravmax=<deg> (0 = off) the gravity guard. */
  AFRAME.registerComponent('gyro-hold', {
    schema: {
      maxDeg: {type: 'number', default: 20},
      maxMs: {type: 'number', default: 1500},
      gravMaxDeg: {type: 'number', default: 50},
      gravityLock: {type: 'boolean', default: true}
    },

    init: function () {
      var q = location.search;
      this.enabled = !/[?&]gyro=0(&|$)/.test(q);
      this.gravLock = this.data.gravityLock && !/[?&]gravlock=0(&|$)/.test(q);
      var gm = q.match(/[?&]gravmax=([\d.]+)/);
      this.gravMaxDeg = gm ? parseFloat(gm[1]) : this.data.gravMaxDeg;
      this.gravOff = !(this.gravMaxDeg > 0);
      this.available = false;
      this.holding = false;
      this._accepts = 0; this._rejectStreak = 0;

      this._q = new THREE.Quaternion();
      this._qLost = new THREE.Quaternion();
      this._qInv = new THREE.Quaternion();
      this._dq = new THREE.Quaternion();
      this._mLast = new THREE.Matrix4();
      this._mLost = new THREE.Matrix4();
      this._mDelta = new THREE.Matrix4();
      this._mOut = new THREE.Matrix4();
      this._euler = new THREE.Euler();
      this._up = new THREE.Vector3();
      this._camDir = new THREE.Vector3();
      this._zee = new THREE.Vector3(0, 0, 1);
      this._q0 = new THREE.Quaternion();
      // -90 deg about X: the fixed device -> three.js frame change.
      this._q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));

      this.state = {available: false, holding: false, deg: 0, ms: 0, gravDeg: null, gravOff: this.gravOff, tiltDeg: null};
      window.__gyroHold = this.state;

      this._onOrient = this._onOrient.bind(this);
      this._onFound = this._onFound.bind(this);
      this._onLost = this._onLost.bind(this);
      this._validator = this._validate.bind(this);
      window.addEventListener('deviceorientation', this._onOrient);
      this.el.addEventListener('targetFound', this._onFound);
      this.el.addEventListener('targetLost', this._onLost);
    },

    remove: function () {
      window.removeEventListener('deviceorientation', this._onOrient);
      this.el.removeEventListener('targetFound', this._onFound);
      this.el.removeEventListener('targetLost', this._onLost);
      var c = this._controller();
      if (c) { c.gravityUp = null; c.tiltHintDeg = null; if (c.poseValidator === this._validator) c.poseValidator = null; }
    },

    _controller: function () {
      var sys = this.el.sceneEl && this.el.sceneEl.systems['mindar-image-system'];
      return sys && sys.controller;
    },

    _onOrient: function (e) {
      if (e.alpha === null || e.alpha === undefined) return;
      this.available = this.state.available = true;
      this._tOrient = performance.now();
      var d = Math.PI / 180;
      var screenAngle = (screen.orientation && screen.orientation.angle ? screen.orientation.angle : (window.orientation || 0)) * d;
      this._euler.set(e.beta * d, e.alpha * d, -e.gamma * d, 'YXZ');
      this._q.setFromEuler(this._euler);
      this._q.multiply(this._q1);
      this._q.multiply(this._q0.setFromAxisAngle(this._zee, -screenAngle));

      // Camera elevation (looking down = positive) and world up in the camera
      // frame, for the tracker.
      this._camDir.set(0, 0, -1).applyQuaternion(this._q);
      this.state.tiltDeg = Math.max(0, -Math.asin(Math.max(-1, Math.min(1, this._camDir.y))) * 180 / Math.PI);
      this._qInv.copy(this._q).invert();
      this._up.set(0, 1, 0).applyQuaternion(this._qInv);
      var c = this._controller();
      if (c) {
        c.gravityUp = this.gravLock ? {x: this._up.x, y: this._up.y, z: this._up.z, t: performance.now()} : null;
        c.tiltHintDeg = this.state.tiltDeg;
        c.poseValidator = this._validator;
      }
    },

    // Called by the tracker for every candidate pose before it is adopted.
    // m: the anchor's display matrix (column-major); its Y column is the
    // label's up direction, i.e. the bottle axis.
    _validate: function (m) {
      if (this.gravOff || !this.available) return true;
      if (performance.now() - this._tOrient > 500) return true;   // stale sensor
      var ax = m[4], ay = m[5], az = m[6];
      var n = Math.sqrt(ax * ax + ay * ay + az * az);
      if (!(n > 0)) return true;
      var c = (ax * this._up.x + ay * this._up.y + az * this._up.z) / n;
      var deg = Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
      this.state.gravDeg = deg;
      if (deg <= this.gravMaxDeg) { this._accepts++; this._rejectStreak = 0; return true; }
      this._rejectStreak++;
      if (this._accepts === 0 && this._rejectStreak > 90) {
        console.warn('[gyro-hold] gravity guard never accepted a pose; disabling it');
        this.gravOff = this.state.gravOff = true;
        return true;
      }
      return false;
    },

    _onFound: function () { this._end(false); },

    _onLost: function () {
      if (!this.enabled || !this._haveLast) return;
      this._mLost.copy(this._mLast);
      this._qLost.copy(this._q);
      this._t0 = performance.now();
      this.holding = this.state.holding = true;
      this.el.emit('gyrohold-start', null, false);
    },

    _end: function (hide) {
      if (!this.holding) return;
      this.holding = this.state.holding = false;
      if (hide) this.el.object3D.visible = false;
      this.el.emit('gyrohold-end', {timedOut: !!hide}, false);
    },

    tick: function () {
      var obj = this.el.object3D;
      if (!this.holding) {
        // Remember the live pose. Test the matrix, not `visible`: MindAR's
        // lost-state matrix is all zeros (m33 = 0).
        if (obj.visible && obj.matrix.elements[15] !== 0) {
          this._mLast.copy(obj.matrix);
          this._haveLast = true;
        }
        return;
      }
      var ms = performance.now() - this._t0;
      this._dq.copy(this._q).invert().multiply(this._qLost);
      var deg = this.available ? 2 * Math.acos(Math.min(1, Math.abs(this._dq.w))) * 180 / Math.PI : 0;
      this.state.deg = deg; this.state.ms = ms;
      if (ms > this.data.maxMs || deg > this.data.maxDeg) { this._end(true); return; }
      if (this.available) {
        this._mDelta.makeRotationFromQuaternion(this._dq);
        this._mOut.multiplyMatrices(this._mDelta, this._mLost);
      } else {
        this._mOut.copy(this._mLost);
      }
      // Assign our own matrix: the current one is MindAR's shared all-zero
      // `invisibleMatrix`, which must not be written into.
      obj.matrix = this._mOut;
      obj.matrixWorldNeedsUpdate = true;
      // MindAR emits targetLost and only then sets visible = false, so a
      // listener cannot keep it visible. tick() runs later and wins.
      obj.visible = true;
    }
  });

  /* ------------------------------------------------------------------ */
  /* Audio player with a Web Audio fallback                              */
  /* ------------------------------------------------------------------ */

  /* Some iOS builds report an <audio> element as duration 0 / ended right
   * after play(), so it never sounds. This wrapper behaves like the element
   * (currentTime, duration, paused, ended, play, pause, events) and, if the
   * element looks broken once the Web Audio copy is decoded, plays the same
   * file through Web Audio instead. ?audio=wa / ?audio=el force a mode. */
  var EVENTS = ['play', 'pause', 'ended', 'error', 'loadedmetadata'];
  var FORCE = (location.search.match(/[?&]audio=(wa|el)/) || [])[1] || null;
  var players = [];

  function Player(el) {
    this.el = el;
    this.url = el.currentSrc || el.getAttribute('src');
    this.mode = FORCE === 'wa' ? 'wa' : 'el';
    this.ls = {};
    this.ctx = null; this.gain = null; this.buffer = null; this.src = null;
    this.playing = false; this.offset = 0; this.t0 = 0;
    var self = this;
    EVENTS.forEach(function (e) { el.addEventListener(e, function () { if (self.mode === 'el') self._emit(e); }); });
    players.push(this);
  }
  Player.prototype.elHealthy = function () { var d = this.el.duration; return isFinite(d) && d > 0.5; };
  // Must run inside a user gesture.
  Player.prototype.prime = function () {
    var self = this;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this.ctx) { this.ctx = new AC(); this.gain = this.ctx.createGain(); this.gain.connect(this.ctx.destination); }
      if (this.ctx.resume) this.ctx.resume();
      var b = this.ctx.createBuffer(1, 1, 22050), s = this.ctx.createBufferSource();
      s.buffer = b; s.connect(this.ctx.destination); s.start(0);   // the classic iOS unlock
    } catch (e) { return; }
    // Also touch the element inside the gesture, so it may play later.
    try { var p = this.el.play(); if (p && p.then) p.then(function () { self.el.pause(); self.el.currentTime = 0; }, function () {}); } catch (e) {}
    if (this.buffer || this._loading) return;
    this._loading = true;
    fetch(this.url).then(function (r) { return r.arrayBuffer(); }).then(function (ab) {
      return new Promise(function (res, rej) { var p = self.ctx.decodeAudioData(ab, res, rej); if (p && p.then) p.then(res, rej); });
    }).then(function (buf) { self.buffer = buf; if (self.mode === 'wa') self._emit('loadedmetadata'); })
      .catch(function (e) { console.warn('[ar-narration] decode failed', e); });
  };
  Player.prototype._choose = function () {
    if (FORCE === 'el') { this.mode = 'el'; return; }
    if (this.mode === 'el' && !this.elHealthy() && this.buffer) {
      console.warn('[ar-narration] <audio> unusable; switching to Web Audio');
      this.mode = 'wa';
      try { this.el.pause(); } catch (e) {}
    }
  };
  Player.prototype._emit = function (e) { (this.ls[e] || []).slice().forEach(function (f) { try { f({type: e}); } catch (x) { console.error(x); } }); };
  Player.prototype.addEventListener = function (e, f) { (this.ls[e] = this.ls[e] || []).push(f); };
  Player.prototype.removeEventListener = function (e, f) { var a = this.ls[e]; if (a && a.indexOf(f) >= 0) a.splice(a.indexOf(f), 1); };
  Player.prototype._now = function () {
    if (!this.playing) return this.offset;
    return Math.min(this.buffer.duration, this.offset + this.ctx.currentTime - this.t0);
  };
  Player.prototype._stopSrc = function () {
    if (!this.src) return;
    var s = this.src; this.src = null; s.onended = null;
    try { s.stop(); } catch (e) {} try { s.disconnect(); } catch (e) {}
  };
  Player.prototype._startAt = function (t) {
    var self = this;
    this._stopSrc();
    var s = this.ctx.createBufferSource();
    s.buffer = this.buffer; s.connect(this.gain);
    s.onended = function () {
      if (self.src !== s) return;
      self.src = null; self.playing = false; self.offset = self.buffer.duration;
      self._emit('ended');
    };
    this.offset = Math.max(0, Math.min(t, this.buffer.duration));
    this.t0 = this.ctx.currentTime; this.src = s;
    s.start(0, this.offset);
    this.playing = true;
  };
  Player.prototype.play = function () {
    this._choose();
    if (this.mode === 'el') return this.el.play();
    if (!this.buffer) return Promise.reject(new Error('audio not decoded yet'));
    if (this.ctx.resume) this.ctx.resume();
    if (this.playing) return Promise.resolve();
    if (this.offset >= this.buffer.duration - 0.05) this.offset = 0;
    this._startAt(this.offset); this._emit('play');
    return Promise.resolve();
  };
  Player.prototype.pause = function () {
    if (this.mode === 'el') return this.el.pause();
    if (!this.playing) return;
    this.offset = this._now(); this._stopSrc(); this.playing = false; this._emit('pause');
  };
  Object.defineProperties(Player.prototype, {
    currentTime: {
      get: function () { return this.mode === 'el' ? this.el.currentTime : this._now(); },
      set: function (v) {
        if (this.mode === 'el') { this.el.currentTime = v; return; }
        if (this.playing) this._startAt(v); else this.offset = Math.max(0, v);
      }
    },
    duration: {get: function () { return this.mode === 'el' ? this.el.duration : (this.buffer ? this.buffer.duration : NaN); }},
    paused: {get: function () { return this.mode === 'el' ? this.el.paused : !this.playing; }},
    ended: {get: function () { return this.mode === 'el' ? this.el.ended : (!!this.buffer && !this.playing && this.offset >= this.buffer.duration - 0.05); }}
  });
  MINDARC.AudioPlayer = Player;

  /* ------------------------------------------------------------------ */
  /* ar-narration                                                        */
  /* ------------------------------------------------------------------ */

  /* Plays an <audio> while the target is visible and keeps an animation in
   * step with it. Put it on the entity that has `animation-mixer` (or set
   * `mixer`), anywhere under the mindar-image-target.
   *
   *   src       #id of an <audio> element (in <a-assets> or the page)
   *   offset    seconds the animation lags the audio (animation t = audio t - offset)
   *   rewind    seconds to step back when the target is really lost
   *   lostDelay ms to wait after a loss before pausing (covers gyro-hold)
   *   autoplay  start when the target is found (needs MINDARC.unlock() first on iOS)
   *
   * Events on the entity: narration-play, narration-pause, narration-ended,
   * narration-blocked (play() refused: ask the user to tap, then call
   * el.components['ar-narration'].play()).
   * Methods: play(), pause(), replay(). */
  AFRAME.registerComponent('ar-narration', {
    schema: {
      src: {type: 'selector'},
      mixer: {type: 'selector'},
      offset: {type: 'number', default: 0},
      rewind: {type: 'number', default: 1},
      lostDelay: {type: 'number', default: 1500},
      autoplay: {type: 'boolean', default: true}
    },
    init: function () {
      var self = this;
      if (!this.data.src) { console.warn('[ar-narration] no src'); return; }
      this.audio = this.data.src.__mindarcPlayer || (this.data.src.__mindarcPlayer = new Player(this.data.src));
      this.audio.el.loop = false;
      this.finished = false;
      this.visible = false;
      this.anchor = this.el.closest('[mindar-image-target]');
      this._onFound = function () {
        self.visible = true;
        if (self._lostTimer) { clearTimeout(self._lostTimer); self._lostTimer = null; }
        if (self.data.autoplay && !self.finished) self.play();
      };
      this._onLost = function () {
        self.visible = false;
        if (self._lostTimer) return;
        self._lostTimer = setTimeout(function () {
          self._lostTimer = null;
          if (self.visible || self.audio.paused) return;
          self.pause();
          self.audio.currentTime = Math.max(0, self.audio.currentTime - self.data.rewind);
        }, self.data.lostDelay);
      };
      this._onEnded = function () {
        var d = self.audio.duration;
        if (isFinite(d) && self.audio.currentTime < d - 0.5) return;   // spurious ended
        self.finished = true;
        self.el.emit('narration-ended', null, false);
      };
      if (this.anchor) {
        this.anchor.addEventListener('targetFound', this._onFound);
        this.anchor.addEventListener('targetLost', this._onLost);
      }
      this.audio.addEventListener('ended', this._onEnded);
    },
    remove: function () {
      if (this.anchor) {
        this.anchor.removeEventListener('targetFound', this._onFound);
        this.anchor.removeEventListener('targetLost', this._onLost);
      }
      if (this.audio) { this.audio.removeEventListener('ended', this._onEnded); this.audio.pause(); }
    },
    play: function () {
      var self = this;
      if (!this.audio) return;
      var p = this.audio.play();
      if (p && p.then) {
        p.then(function () { self.el.emit('narration-play', null, false); },
          function (e) { self.el.emit('narration-blocked', {error: e}, false); });
      }
    },
    pause: function () {
      if (!this.audio) return;
      this.audio.pause();
      this.el.emit('narration-pause', null, false);
    },
    replay: function () {
      if (!this.audio) return;
      this.finished = false;
      this.audio.currentTime = 0;
      if (this.visible) this.play();
    },
    tick: function () {
      if (!this.audio) return;
      var host = this.data.mixer || this.el;
      var comp = host.components && host.components['animation-mixer'];
      // Pin the animation clock to the audio on every frame, paused or not:
      // animation-mixer runs its own clock otherwise and the content would
      // perform the whole scene unattended.
      if (comp && comp.mixer) comp.mixer.setTime(Math.max(0, this.audio.currentTime - this.data.offset));
    }
  });

  /* ------------------------------------------------------------------ */
  /* MINDARC.unlock                                                      */
  /* ------------------------------------------------------------------ */

  // Call synchronously inside a click/touch handler. Returns a promise that
  // resolves with {motion: 'granted' | 'denied' | 'not-required'}.
  MINDARC.unlock = function () {
    document.querySelectorAll('[ar-narration]').forEach(function (el) {
      var src = el.getAttribute('ar-narration');
      var m = src && /src:\s*#([^;\s]+)/.exec(typeof src === 'string' ? src : '');
      var a = m ? document.getElementById(m[1]) : (el.components['ar-narration'] && el.components['ar-narration'].data.src);
      if (a && !a.__mindarcPlayer) a.__mindarcPlayer = new Player(a);
    });
    players.forEach(function (p) { p.prime(); });
    var DOE = window.DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      return DOE.requestPermission().then(function (s) { return {motion: s}; }, function () { return {motion: 'denied'}; });
    }
    return Promise.resolve({motion: 'not-required'});
  };

  /* ------------------------------------------------------------------ */
  /* tap-to-open                                                         */
  /* ------------------------------------------------------------------ */

  /* Tap the content to stop AR and open a URL. Builds an invisible hit box
   * around `target` (skinned meshes are unreliable to raycast: their bounds
   * follow the bind pose, not the animation). The camera is released before
   * navigating, and on returning through the back/forward cache the page
   * reloads so AR can start again cleanly.
   * Needs a raycaster on the camera, e.g.
   *   <a-camera cursor="rayOrigin: mouse" raycaster="objects: .tappable">
   * URL ?tapurl= overrides the URL for testing. */
  var LEFT_KEY = 'mindarc-left';
  AFRAME.registerComponent('tap-to-open', {
    schema: {
      url: {type: 'string', default: ''},
      target: {type: 'selector'},
      margin: {type: 'number', default: 1.25},
      newTab: {type: 'boolean', default: false},
      whilePlaying: {type: 'selector'},   // optional entity with ar-narration
      debug: {type: 'boolean', default: false}
    },
    init: function () {
      var self = this;
      this.url = new URLSearchParams(location.search).get('tapurl') || this.data.url;
      this.el.classList.add('tappable');
      this.target = this.data.target || this.el.parentEl;
      this._build = this._build.bind(this);
      if (this.target.getObject3D('mesh')) this._build();
      this.target.addEventListener('model-loaded', this._build);
      this.el.addEventListener('click', function () { self._go(); });
    },
    _build: function () {
      var parent = this.el.object3D;
      var box = measureLocal(this.target.getObject3D('mesh') || this.target.object3D, parent);
      if (!box) return;
      var size = new THREE.Vector3(), centre = new THREE.Vector3();
      box.getSize(size).multiplyScalar(this.data.margin);
      box.getCenter(centre);
      var mat = new THREE.MeshBasicMaterial({transparent: true, opacity: this.data.debug ? 0.25 : 0, color: 0xff00ff, depthWrite: false});
      var mesh = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), mat);
      mesh.position.copy(centre);
      this.el.setObject3D('mesh', mesh);
    },
    _go: function () {
      if (!this.url || this._leaving) return;
      var n = this.data.whilePlaying && this.data.whilePlaying.components['ar-narration'];
      if (n && (!n.audio || n.audio.paused)) return;
      if (this.data.newTab) { window.open(this.url, '_blank', 'noopener'); return; }
      this._leaving = true;
      try { var sys = this.el.sceneEl.systems['mindar-image-system']; if (sys && sys.stop) sys.stop(); } catch (e) {}
      try { if (n) n.pause(); } catch (e) {}
      try { sessionStorage.setItem(LEFT_KEY, '1'); } catch (e) {}
      window.location.href = this.url;
    }
  });
  window.addEventListener('pageshow', function (ev) {
    var left = false;
    try { left = sessionStorage.getItem(LEFT_KEY) === '1'; sessionStorage.removeItem(LEFT_KEY); } catch (e) {}
    if (ev.persisted && left) location.reload();
  });

  /* ------------------------------------------------------------------ */
  /* blob-shadow                                                         */
  /* ------------------------------------------------------------------ */

  /* Soft round contact shadow on the base plane (y = 0 of its parent, so put
   * it inside cylinder-space next to the model). Follows the target's feet
   * (bones named in `bones`, comma separated) or its origin, and fades as
   * they lift. Sizes in parent units (mm in cylinder-space). */
  AFRAME.registerComponent('blob-shadow', {
    schema: {
      target: {type: 'selector'},
      bones: {type: 'string', default: ''},
      radius: {type: 'number', default: 25},
      opacity: {type: 'number', default: 0.45},
      liftFade: {type: 'number', default: 10}
    },
    init: function () {
      var S = 128, c = document.createElement('canvas');
      c.width = c.height = S;
      var ctx = c.getContext('2d'), g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
      g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.45, 'rgba(0,0,0,0.72)');
      g.addColorStop(0.75, 'rgba(0,0,0,0.22)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
      var tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.mat = new THREE.MeshBasicMaterial({map: tex, transparent: true, opacity: this.data.opacity, depthWrite: false, side: THREE.DoubleSide});
      this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
      this.mesh.rotation.x = -Math.PI / 2;
      this.mesh.renderOrder = 1;
      this.el.setObject3D('mesh', this.mesh);
      this._v = new THREE.Vector3(); this._a = new THREE.Vector3();
      this.points = null;
      var self = this, src = this.data.target;
      if (src) {
        var grab = function () { self._find(src); };
        grab(); src.addEventListener('model-loaded', grab);
      }
    },
    _find: function (src) {
      var obj = src.getObject3D('mesh');
      var names = this.data.bones.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      var found = [];
      if (obj && names.length) obj.traverse(function (n) { if (n.isBone && names.indexOf(n.name) >= 0) found.push(n); });
      this.points = found.length ? found : [src.object3D];
    },
    tick: function () {
      var o = this.el.object3D, parent = o.parent;
      var r = this.data.radius;
      if (!this.points || !parent) { o.scale.setScalar(r * 2); return; }
      this._v.set(0, 0, 0);
      for (var i = 0; i < this.points.length; i++) { this.points[i].getWorldPosition(this._a); this._v.add(this._a); }
      this._v.divideScalar(this.points.length);
      parent.worldToLocal(this._v);
      if (!isFinite(this._v.x)) return;
      var k = 1 - Math.min(1, Math.max(0, this._v.y) / Math.max(1e-6, this.data.liftFade));
      o.position.set(this._v.x, 0.05, this._v.z);
      o.scale.setScalar(r * 2 * (0.75 + 0.25 * k));
      this.mat.opacity = this.data.opacity * (0.25 + 0.75 * k);
    },
    remove: function () {
      this.mesh.geometry.dispose(); if (this.mat.map) this.mat.map.dispose(); this.mat.dispose();
      this.el.removeObject3D('mesh');
    }
  });

  /* ------------------------------------------------------------------ */
  /* env-lighting                                                        */
  /* ------------------------------------------------------------------ */

  /* Procedural "studio" environment run through PMREM, so PBR metals have
   * something to reflect (with no environment they render nearly black).
   * No HDR file, works offline. Put on <a-scene>. */
  AFRAME.registerComponent('env-lighting', {
    schema: {
      intensity: {type: 'number', default: 1},
      brightness: {type: 'number', default: 1},
      blur: {type: 'number', default: 0.15}
    },
    init: function () {
      var sceneEl = this.el.sceneEl || this.el;
      if (sceneEl.renderer) this.build(); else sceneEl.addEventListener('renderstart', this.build.bind(this));
    },
    build: function () {
      var sceneEl = this.el.sceneEl || this.el, renderer = sceneEl.renderer;
      if (!renderer || this.built) return;
      this.built = true;
      var d = this.data, B = d.brightness, env = new THREE.Scene();
      env.add(new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10),
        new THREE.MeshBasicMaterial({color: new THREE.Color(0x3a3a42).multiplyScalar(B), side: THREE.BackSide})));
      var panel = function (w, h, color, pos, rot) {
        var m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
          new THREE.MeshBasicMaterial({color: new THREE.Color(color).multiplyScalar(B), side: THREE.DoubleSide}));
        m.position.set(pos[0], pos[1], pos[2]); m.rotation.set(rot[0], rot[1], rot[2]); env.add(m);
      };
      var HP = Math.PI / 2;
      panel(7, 7, 0xffffff, [0, 4.9, 0], [HP, 0, 0]);
      panel(6, 4, 0xffd9b0, [-4.9, 0.5, 0], [0, HP, 0]);
      panel(6, 4, 0xbcd2ff, [4.9, 0.5, 0], [0, -HP, 0]);
      panel(6, 4, 0x9aa0aa, [0, 0.5, -4.9], [0, 0, 0]);
      panel(10, 10, 0x14161a, [0, -4.9, 0], [-HP, 0, 0]);
      var pmrem = new THREE.PMREMGenerator(renderer);
      pmrem.compileEquirectangularShader();
      this.rt = pmrem.fromScene(env, d.blur);
      sceneEl.object3D.environment = this.rt.texture;
      pmrem.dispose();
      env.traverse(function (o) { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
      var apply = function () {
        sceneEl.object3D.traverse(function (o) {
          if (!o.material) return;
          (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) {
            if ('envMapIntensity' in m) { m.envMapIntensity = d.intensity; m.needsUpdate = true; }
          });
        });
      };
      apply();
      sceneEl.addEventListener('model-loaded', apply);
    },
    remove: function () {
      var sceneEl = this.el.sceneEl || this.el;
      sceneEl.object3D.environment = null;
      if (this.rt) this.rt.dispose();
    }
  });

  /* ------------------------------------------------------------------ */
  /* debug-hud                                                           */
  /* ------------------------------------------------------------------ */

  /* Put on <a-scene>, or add ?debug=1 to any page that loads this file. Shows
   * detection and tracking counters, the calibration, the camera and the
   * gyro-hold state. Pair it with `mindar-image="debug: true"` (or ?debug=1)
   * so the tracker publishes per-frame data. */
  AFRAME.registerComponent('debug-hud', {
    init: function () {
      var box = this.box = document.createElement('pre');
      box.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99999;margin:0;padding:6px 8px;max-width:92vw;' +
        'font:11px/1.35 ui-monospace,Menlo,monospace;color:#d6ffe0;background:rgba(0,0,0,.62);border-radius:6px;pointer-events:none;white-space:pre-wrap';
      document.body.appendChild(box);
      this._t = 0; this._frames = 0; this._fps = 0; this._tf = performance.now();
    },
    remove: function () { if (this.box) this.box.remove(); },
    tick: function (t) {
      this._frames++;
      var now = performance.now();
      if (now - this._tf > 1000) { this._fps = this._frames * 1000 / (now - this._tf); this._frames = 0; this._tf = now; }
      if (t - this._t < 250) return;
      this._t = t;
      var L = [], f = function (x, n) { return typeof x === 'number' && isFinite(x) ? x.toFixed(n === undefined ? 1 : n) : '-'; };
      var cal = calibration();
      L.push('FPS ' + f(this._fps, 0) + '   CAL C ' + f(cal.circumferenceMM) + ' W ' + f(cal.targetWidthMM) + ' ph ' + f(cal.phaseU, 3) + ' arc ' + f(cal.arcAngleDeg, 0) + 'deg');
      var cs = window.__camSettings, ci = window.__camInfo;
      if (cs) L.push('CAM ' + (cs.width || '?') + 'x' + (cs.height || '?') + (ci ? ' ' + (ci.switched ? 'switched ' : '') + (ci.label || '') : ''));
      var det = window.__mindarDet;
      if (det) L.push('DET try ' + det.try + ' ok ' + det.ok + ' nomatch ' + det.nomatch + ' nopose ' + det.nopose + ' matches ' + det.last + '/' + det.max);
      var dbg = window.__mindarDebug, d = dbg && dbg[dbg.length - 1];
      if (d) {
        L.push('TRK pts ' + d.numGoodTrack + ' warm ' + d.warm + '/' + d.warmNeed + (d.showing ? ' SHOW' : '') + (d.rewarming ? ' rewarm' : ''));
        L.push('    rec ' + d.recCount + ' rej ' + d.rej + ' poseRej ' + d.poseRej + ' gravRej ' + d.gravRej + ' refitNull ' + d.refitNull + ' thin ' + d.trkThin);
      } else if (!det) {
        L.push('no tracker data yet (enable mindar-image debug or ?debug=1)');
      }
      var g = window.__gyroHold;
      if (g) L.push('GYRO ' + (g.available ? 'on' : 'off') + ' tilt ' + f(g.tiltDeg, 0) + ' grav ' + f(g.gravDeg, 0) + (g.gravOff ? ' (guard off)' : '') + (g.holding ? ' HOLD ' + f(g.deg, 0) + 'deg ' + f(g.ms, 0) + 'ms' : ''));
      this.box.textContent = L.join('\n');
    }
  });

  if (/[?&]debug=1(&|$)/.test(location.search)) {
    var addHud = function () { var s = document.querySelector('a-scene'); if (s && !s.hasAttribute('debug-hud')) s.setAttribute('debug-hud', ''); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addHud); else addHud();
  }
})();
