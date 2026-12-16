/* mindar-cylinder studio: set up a wrapped-label AR target, place content,
 * preview it on a virtual bottle, test it and export a static site.
 * Everything runs in the browser; nothing is uploaded anywhere. */
(function () {
  'use strict';
  var S = window.MINDARC_STUDIO, STORE = window.MINDARC_STORE;
  var $ = function (id) { return document.getElementById(id); };
  var P = S.defaultProject();          // the project being edited
  var blobs = {};                      // asset name -> Blob
  var urls = {};                       // asset name -> object URL
  var labelImg = null;                 // decoded label image
  var trackPoints = null;              // feature points of the last compile, label-image px

  /* ---------------------------------------------------------------- */
  /* helpers                                                           */
  /* ---------------------------------------------------------------- */

  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, ms || 3200);
  }
  function setBlob(name, blob) {
    if (urls[name]) URL.revokeObjectURL(urls[name]);
    if (blob) { blobs[name] = blob; urls[name] = URL.createObjectURL(blob); } else { delete blobs[name]; delete urls[name]; }
  }
  function ext(file, fallback) { var m = /\.([a-z0-9]+)$/i.exec(file.name || ''); return (m ? m[1] : fallback).toLowerCase(); }
  function num(id) { var v = parseFloat($(id).value); return isFinite(v) ? v : 0; }
  function fmt(x, n) { return (+x).toFixed(n === undefined ? 1 : n); }
  function compileKey() { return [P.label.image, P.label.imageWidth, P.label.imageHeight, JSON.stringify(P.target.crop)].join('|'); }
  function targetIsFresh() { return !!blobs[P.target.file] && P.target.compiledFor === compileKey(); }
  function loadImage(url) {
    return new Promise(function (res, rej) { var i = new Image(); i.onload = function () { res(i); }; i.onerror = rej; i.src = url; });
  }

  var saveTimer = null;
  function autosave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { STORE.save(P, blobs).catch(function (e) { console.warn('autosave failed', e); }); }, 600);
  }

  /* ---------------------------------------------------------------- */
  /* bottle presets                                                    */
  /* ---------------------------------------------------------------- */

  // Shapes as [height fraction, radius fraction] of (bottle height, body radius).
  var PRESETS = {
    longneck: [[0, 1], [0.51, 1], [0.56, 0.93], [0.65, 0.57], [0.76, 0.54], [0.89, 0.41], [1, 0.41]],
    stubby: [[0, 1], [0.66, 1], [0.78, 0.8], [0.88, 0.55], [1, 0.5]]
  };
  function presetProfile(name) {
    var shape = PRESETS[name]; if (!shape) return '';
    var R = P.bottle.circumferenceMM / (2 * Math.PI), H = P.bottle.heightMM;
    return shape.map(function (q) { return fmt(q[0] * H, 1) + ' ' + fmt(q[1] * R, 2); }).join(', ');
  }

  /* ---------------------------------------------------------------- */
  /* form <-> project                                                  */
  /* ---------------------------------------------------------------- */

  function fillForm() {
    $('p-name').value = P.name || '';
    $('label-w').value = P.label.widthMM; $('label-h').value = P.label.heightMM; $('label-b').value = P.label.bottomMM;
    $('bottle-c').value = fmt(P.bottle.circumferenceMM, 1); $('bottle-d').value = fmt(P.bottle.circumferenceMM / Math.PI, 1);
    $('bottle-h').value = P.bottle.heightMM;
    $('bottle-preset').value = P.bottle.preset || (P.bottle.profile ? 'custom' : '');
    $('bottle-profile').value = P.bottle.profile || '';
    $('profile-wrap').hidden = $('bottle-preset').value !== 'custom';
    $('phase').value = P.target.phase;
    document.querySelectorAll('input[name=ctype]').forEach(function (r) { r.checked = r.value === P.content.type; });
    var c = P.content;
    [['c-angle', c.angleDeg], ['c-dist', c.distanceMM], ['c-height', c.heightMM], ['c-rot', c.rotationDeg]].forEach(function (a) {
      $(a[0]).value = a[1]; $(a[0] + '-n').value = a[1];
    });
    $('c-fit').value = c.fitHeightMM; $('c-scale').value = c.scale; $('c-loop').value = c.loop || 'repeat';
    ensureClipOption(c.clip); $('c-clip').value = c.clip;
    $('a-offset').value = P.audio.offset || 0;
    $('o-occ').checked = P.occluder.enabled; $('o-occ-show').checked = !!P.occluder.debug; $('o-gyro').checked = P.gyroHold.enabled;
    $('o-tap').value = P.tapUrl || '';
    $('u-title').value = P.ui.title; $('u-start').value = P.ui.start; $('u-scan').value = P.ui.scan;
    $('model-fields').hidden = c.type !== 'model';
  }

  function ensureClipOption(v) {
    var sel = $('c-clip');
    if (v && v !== '*' && !Array.prototype.some.call(sel.options, function (o) { return o.value === v; })) {
      var o = document.createElement('option'); o.value = o.textContent = v; sel.appendChild(o);
    }
  }

  function readForm(changedId) {
    P.name = $('p-name').value;
    P.label.widthMM = num('label-w') || P.label.widthMM;
    P.label.heightMM = num('label-h') || P.label.heightMM;
    P.label.bottomMM = num('label-b');
    if (changedId === 'bottle-d') P.bottle.circumferenceMM = num('bottle-d') * Math.PI;
    else P.bottle.circumferenceMM = num('bottle-c') || P.bottle.circumferenceMM;
    P.bottle.heightMM = num('bottle-h') || P.bottle.heightMM;
    var preset = $('bottle-preset').value;
    P.bottle.preset = preset;
    if (preset === 'custom') P.bottle.profile = $('bottle-profile').value.trim();
    else P.bottle.profile = presetProfile(preset);
    P.target.phase = parseFloat($('phase').value);
    var t = document.querySelector('input[name=ctype]:checked'); P.content.type = t ? t.value : 'demo';
    var c = P.content;
    c.angleDeg = num('c-angle-n'); c.distanceMM = num('c-dist-n'); c.heightMM = num('c-height-n'); c.rotationDeg = num('c-rot-n');
    c.fitHeightMM = num('c-fit'); c.scale = num('c-scale') || 1; c.clip = $('c-clip').value; c.loop = $('c-loop').value;
    P.audio.offset = num('a-offset');
    P.occluder.enabled = $('o-occ').checked; P.occluder.debug = $('o-occ-show').checked; P.gyroHold.enabled = $('o-gyro').checked;
    P.tapUrl = $('o-tap').value.trim();
    P.ui.title = $('u-title').value; P.ui.start = $('u-start').value; P.ui.scan = $('u-scan').value;
  }

  function onFormChange(e) {
    var id = e && e.target && e.target.id;
    // keep slider and number box in step
    if (id && /^c-(angle|dist|height|rot)(-n)?$/.test(id)) {
      var base = id.replace(/-n$/, ''); $(base).value = e.target.value; $(base + '-n').value = e.target.value;
    }
    readForm(id);
    if (id === 'bottle-d' || id === 'bottle-c') { $('bottle-c').value = fmt(P.bottle.circumferenceMM, 1); $('bottle-d').value = fmt(P.bottle.circumferenceMM / Math.PI, 1); }
    if (id === 'bottle-preset') { $('profile-wrap').hidden = P.bottle.preset !== 'custom'; if (P.bottle.preset === 'custom' && !$('bottle-profile').value) $('bottle-profile').value = presetProfile('longneck'); readForm(); }
    $('model-fields').hidden = P.content.type !== 'model';
    var transformOnly = id && /^c-(angle|dist|height|rot|fit|scale)/.test(id);
    refresh(transformOnly);
  }

  /* ---------------------------------------------------------------- */
  /* notes                                                             */
  /* ---------------------------------------------------------------- */

  function updateNotes() {
    var d = S.derive(P);
    var la = d.labelArcDeg, warnLabel = la > 360 ? ' <span class="warn">The label is longer than the circumference: check both numbers.</span>' : '';
    $('label-note').innerHTML = 'Bottle radius <b>' + fmt(d.radiusMM, 2) + ' mm</b>. The label wraps <b>' + fmt(la, 0) + '°</b> of the bottle.' + warnLabel;
    var ta = d.targetArcDeg, cls = ta > 240 ? 'warn' : ta < 50 ? 'warn' : 'ok';
    var tip = ta > 240 ? ' Wide targets are harder to recognise; 120–220° works best.' : ta < 50 ? ' Very narrow: recognition only from the front.' : '';
    $('target-note').innerHTML = 'Target <b>' + fmt(d.targetWidthMM, 1) + ' × ' + fmt(d.targetHeightMM, 1) + ' mm</b>, <span class="' + cls + '">' + fmt(ta, 0) + '° of the bottle</span>.' + tip +
      ' Centre <b>' + fmt(d.targetCenterHeightMM, 1) + ' mm</b> above the base.' + (targetIsFresh() ? '' : ' <span class="warn">Needs compiling.</span>');
  }

  /* ---------------------------------------------------------------- */
  /* crop editor                                                       */
  /* ---------------------------------------------------------------- */

  var cv = $('crop-canvas'), cx = cv.getContext('2d'), drag = null;
  function cropScale() { return labelImg ? cv.width / labelImg.width : 1; }
  function drawCrop() {
    if (!labelImg) { cv.width = 600; cv.height = 120; cx.fillStyle = '#0a0d10'; cx.fillRect(0, 0, 600, 120); cx.fillStyle = '#93a1ae'; cx.font = '14px system-ui'; cx.fillText('Choose a label image above', 20, 64); return; }
    var W = Math.min(1600, labelImg.width); cv.width = W; cv.height = Math.round(W * labelImg.height / labelImg.width);
    var k = cropScale(), c = P.target.crop;
    cx.drawImage(labelImg, 0, 0, cv.width, cv.height);
    cx.fillStyle = 'rgba(0,0,0,.55)';
    cx.fillRect(0, 0, cv.width, c.y * k); cx.fillRect(0, (c.y + c.h) * k, cv.width, cv.height);
    cx.fillRect(0, c.y * k, c.x * k, c.h * k); cx.fillRect((c.x + c.w) * k, c.y * k, cv.width, c.h * k);
    if (trackPoints && targetIsFresh()) {
      var css = cv.width / Math.max(1, cv.getBoundingClientRect().width);   // canvas px per CSS px
      cx.fillStyle = '#39c07f'; cx.strokeStyle = '#0a0d10'; cx.lineWidth = css;
      trackPoints.forEach(function (p) { cx.beginPath(); cx.arc(p[0] * k, p[1] * k, 3.5 * css, 0, 7); cx.fill(); cx.stroke(); });
    }
    cx.strokeStyle = '#fff'; cx.lineWidth = Math.max(2, cv.width / 400);
    cx.strokeRect(c.x * k, c.y * k, c.w * k, c.h * k);
    var hs = Math.max(8, cv.width / 70);
    cx.fillStyle = '#fff';
    [[c.x, c.y], [c.x + c.w, c.y], [c.x, c.y + c.h], [c.x + c.w, c.y + c.h]].forEach(function (q) { cx.fillRect(q[0] * k - hs / 2, q[1] * k - hs / 2, hs, hs); });
    var fx = (c.x + P.target.phase * c.w) * k;
    cx.strokeStyle = '#e85d3f'; cx.lineWidth = Math.max(3, cv.width / 300);
    cx.beginPath(); cx.moveTo(fx, c.y * k); cx.lineTo(fx, (c.y + c.h) * k); cx.stroke();
  }
  function evPt(e) {
    var r = cv.getBoundingClientRect(), k = cropScale();
    return [(e.clientX - r.left) * cv.width / r.width / k, (e.clientY - r.top) * cv.height / r.height / k];
  }
  cv.addEventListener('pointerdown', function (e) {
    if (!labelImg) return;
    var p = evPt(e), c = P.target.crop, tol = 14 / cropScale() * (cv.width / cv.getBoundingClientRect().width);
    var corners = [['nw', c.x, c.y], ['ne', c.x + c.w, c.y], ['sw', c.x, c.y + c.h], ['se', c.x + c.w, c.y + c.h]];
    var hit = corners.find(function (q) { return Math.abs(p[0] - q[1]) < tol && Math.abs(p[1] - q[2]) < tol; });
    if (hit) drag = {mode: hit[0], start: p, c0: Object.assign({}, c)};
    else if (p[0] > c.x && p[0] < c.x + c.w && p[1] > c.y && p[1] < c.y + c.h) drag = {mode: 'move', start: p, c0: Object.assign({}, c)};
    else drag = {mode: 'new', start: p, c0: {x: p[0], y: p[1], w: 1, h: 1}};
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', function (e) {
    if (!drag) return;
    var p = evPt(e), c0 = drag.c0, W = labelImg.width, H = labelImg.height, dx = p[0] - drag.start[0], dy = p[1] - drag.start[1];
    var x0 = c0.x, y0 = c0.y, x1 = c0.x + c0.w, y1 = c0.y + c0.h;
    if (drag.mode === 'move') { var nx = Math.min(Math.max(0, x0 + dx), W - c0.w), ny = Math.min(Math.max(0, y0 + dy), H - c0.h); x0 = nx; y0 = ny; x1 = nx + c0.w; y1 = ny + c0.h; }
    else if (drag.mode === 'new') { x0 = Math.min(drag.start[0], p[0]); x1 = Math.max(drag.start[0], p[0]); y0 = Math.min(drag.start[1], p[1]); y1 = Math.max(drag.start[1], p[1]); }
    else {
      if (drag.mode.indexOf('w') >= 0) x0 = c0.x + dx; if (drag.mode.indexOf('e') >= 0) x1 = c0.x + c0.w + dx;
      if (drag.mode.indexOf('n') >= 0) y0 = c0.y + dy; if (drag.mode.indexOf('s') >= 0) y1 = c0.y + c0.h + dy;
    }
    x0 = Math.max(0, Math.min(x0, x1 - 16)); y0 = Math.max(0, Math.min(y0, y1 - 16));
    x1 = Math.min(W, Math.max(x1, x0 + 16)); y1 = Math.min(H, Math.max(y1, y0 + 16));
    P.target.crop = {x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0)};
    drawCrop(); updateNotes();
  });
  cv.addEventListener('pointerup', function () { if (drag) { drag = null; refresh(); } });
  function setCrop(fx, fw) {
    if (!labelImg) return;
    P.target.crop = {x: Math.round(labelImg.width * fx), y: 0, w: Math.round(labelImg.width * fw), h: labelImg.height};
    refresh();
  }

  /* ---------------------------------------------------------------- */
  /* label image                                                       */
  /* ---------------------------------------------------------------- */

  function useLabel(name, blob, keepCrop) {
    setBlob(name, blob);
    P.label.image = name;
    return loadImage(urls[name]).then(function (img) {
      labelImg = img;
      var changed = P.label.imageWidth !== img.width || P.label.imageHeight !== img.height;
      P.label.imageWidth = img.width; P.label.imageHeight = img.height;
      if (!keepCrop || !P.target.crop || changed) {
        P.target.crop = {x: Math.round(img.width * 0.2), y: 0, w: Math.round(img.width * 0.6), h: img.height};
        // keep the mm height consistent with the picture's aspect
        P.label.heightMM = +(P.label.widthMM * img.height / img.width).toFixed(1);
      }
      if (!keepCrop) trackPoints = null;
      fillForm(); refresh();
    });
  }

  /* ---------------------------------------------------------------- */
  /* compile                                                           */
  /* ---------------------------------------------------------------- */

  function compile() {
    if (!labelImg) { toast('Choose a label image first.'); return Promise.reject(new Error('no label')); }
    var c = P.target.crop, w = Math.min(c.w, P.target.maxWidth || 1200), h = Math.round(w * c.h / c.w);
    var can = document.createElement('canvas'); can.width = w; can.height = h;
    can.getContext('2d').drawImage(labelImg, c.x, c.y, c.w, c.h, 0, 0, w, h);
    var compiler = new MINDAR.IMAGE.Compiler();
    var bar = $('compile-bar'); bar.hidden = false; bar.firstChild.style.width = '0';
    $('btn-compile').disabled = true; $('compile-note').textContent = 'Compiling…';
    var key = compileKey();
    return compiler.compileImageTargets([can], function (pc) { bar.firstChild.style.width = pc.toFixed(0) + '%'; }).then(function (list) {
      var buf = compiler.exportData();
      setBlob(P.target.file, new Blob([buf], {type: 'application/octet-stream'}));
      P.target.compiledFor = key;
      var td = list[0].trackingData[0], md = list[0].matchingData;
      var sx = c.w / w;
      trackPoints = td.points.map(function (p) { return [c.x + p.x / td.scale * sx, c.y + p.y / td.scale * sx]; });
      var nTrack = td.points.length, nMatch = md.reduce(function (a, m) { return a + m.maximaPoints.length + m.minimaPoints.length; }, 0);
      var q = nTrack >= 45 ? '<span class="ok">good</span>' : nTrack >= 25 ? '<span class="warn">fair</span>' : '<span class="warn">poor: pick a more detailed area</span>';
      $('compile-note').innerHTML = 'Compiled: <b>' + nTrack + '</b> tracking points (' + q + '), ' + nMatch + ' detection features, ' + fmt(buf.byteLength / 1048576, 2) + ' MB.';
      bar.hidden = true; $('btn-compile').disabled = false;
      drawCrop(); updateNotes(); autosave();
    }, function (e) {
      bar.hidden = true; $('btn-compile').disabled = false; $('compile-note').textContent = 'Compile failed: ' + e.message;
      throw e;
    });
  }
  function ensureCompiled() { return targetIsFresh() ? Promise.resolve() : compile(); }

  /* ---------------------------------------------------------------- */
  /* preview                                                           */
  /* ---------------------------------------------------------------- */

  var scene, camEl, bottleEl, anchorEl, contentEl = null, contentKey = '';
  var orbit = {yaw: 25, pitch: 18, dist: 420};

  function buildPreview() {
    var el = S.el;
    scene = el('a-scene', {embedded: '', 'vr-mode-ui': 'enabled: false', renderer: 'colorManagement: true; antialias: true',
      'env-lighting': 'intensity: 1.1; blur: 0.04', background: 'color: #1b232b', 'loading-screen': 'enabled: false'});
    camEl = el('a-entity', {camera: 'near: 1; far: 20000; fov: 45', 'look-controls': 'enabled: false', 'wasd-controls': 'enabled: false'}, scene);
    el('a-light', {type: 'hemisphere', color: '#ffffff', 'ground-color': '#3b3026', intensity: 1.4}, scene);
    el('a-light', {type: 'directional', intensity: 1.5, position: '300 600 400'}, scene);
    el('a-entity', {geometry: 'primitive: plane; width: 1200; height: 1200', material: 'color: #2a343e; roughness: 1', rotation: '-90 0 0'}, scene);
    el('a-entity', {'studio-grid': ''}, scene);
    bottleEl = el('a-entity', {id: 'studio-bottle'}, scene);
    anchorEl = el('a-entity', {id: 'studio-anchor'}, scene);
    $('preview').appendChild(scene);

    var canvasEl = null, last = null;
    scene.addEventListener('loaded', function () {
      canvasEl = scene.canvas;
      canvasEl.addEventListener('pointerdown', function (e) { last = [e.clientX, e.clientY]; canvasEl.setPointerCapture(e.pointerId); });
      canvasEl.addEventListener('pointermove', function (e) {
        if (!last) return;
        orbit.yaw -= (e.clientX - last[0]) * 0.4; orbit.pitch = Math.max(-80, Math.min(85, orbit.pitch + (e.clientY - last[1]) * 0.3));
        last = [e.clientX, e.clientY]; placeCamera();
      });
      canvasEl.addEventListener('pointerup', function () { last = null; });
      canvasEl.addEventListener('wheel', function (e) { e.preventDefault(); orbit.dist = Math.max(60, Math.min(3000, orbit.dist * Math.exp(e.deltaY * 0.001))); placeCamera(); }, {passive: false});
      placeCamera();
      refresh();
    });
  }

  AFRAME.registerComponent('studio-grid', {
    init: function () {
      var g = new AFRAME.THREE.GridHelper(1000, 50, 0x4a5866, 0x33404c);
      g.position.y = 0.3; this.el.setObject3D('mesh', g);
    }
  });

  function placeCamera() {
    if (!camEl) return;
    var d = S.derive(P), y0 = Math.max(20, d.targetCenterHeightMM);
    var a = orbit.yaw * Math.PI / 180, e = orbit.pitch * Math.PI / 180, o = camEl.object3D;
    o.position.set(orbit.dist * Math.cos(e) * Math.sin(a), y0 + orbit.dist * Math.sin(e), orbit.dist * Math.cos(e) * Math.cos(a));
    // The entity's object3D is a Group, and Object3D.lookAt points a non-camera's
    // +Z at the target; the camera inside looks down -Z, so aim the group at the
    // mirror point behind it.
    o.lookAt(2 * o.position.x, 2 * o.position.y - y0, 2 * o.position.z);
  }

  var labelTexKey = '', labelTex = null;
  function refreshBottle() {
    var THREE = AFRAME.THREE;
    var key = P.label.image + '|' + (labelImg ? labelImg.src : '');
    if (labelImg && key !== labelTexKey) {
      labelTexKey = key;
      if (labelTex) labelTex.dispose();
      labelTex = new THREE.Texture(labelImg); labelTex.colorSpace = THREE.SRGBColorSpace; labelTex.anisotropy = 8; labelTex.needsUpdate = true;
    }
    var old = bottleEl.getObject3D('mesh');
    if (old) old.traverse(function (n) { if (n.geometry) n.geometry.dispose(); if (n.material && n.material.map !== labelTex) n.material.dispose(); });
    bottleEl.setObject3D('mesh', S.bottleObject(THREE, P, labelTex, 0x5a4330));
  }

  function refresh(transformOnly) {
    updateNotes();
    drawCrop();
    autosave();
    if (!scene || !scene.hasLoaded) return;
    var d = S.derive(P);
    MINDAR.IMAGE.setCylinderCalibration({circumferenceMM: d.circumferenceMM, targetWidthMM: d.targetWidthMM, phaseU: d.phaseU});
    // Stand-in for the tracker's anchor: on the label surface at the front
    // column, at the target's vertical centre, one unit = target width.
    anchorEl.object3D.position.set(0, d.targetCenterHeightMM, d.radiusMM);
    anchorEl.object3D.scale.setScalar(d.targetWidthMM);
    refreshBottle();
    var c = P.content;
    var key = JSON.stringify([c.type, c.model, urls[c.model], c.clip, c.loop, P.occluder, P.bottle, d.targetCenterHeightMM.toFixed(3)]);
    if (contentEl && transformOnly && key === contentKey) {
      var around = contentEl.querySelector('#content-around'), spot = contentEl.querySelector('#content-spot');
      var holder = contentEl.querySelector('#content-scale'), model = contentEl.querySelector('#content-model');
      if (around) around.setAttribute('rotation', '0 ' + c.angleDeg + ' 0');
      if (spot) { spot.setAttribute('position', '0 ' + c.heightMM + ' ' + c.distanceMM); spot.setAttribute('rotation', '0 ' + c.rotationDeg + ' 0'); }
      if (holder) holder.setAttribute('scale', c.fitHeightMM > 0 ? '1 1 1' : [c.scale, c.scale, c.scale].join(' '));
      if (model) { if (c.fitHeightMM > 0) model.setAttribute('fit-height', 'height: ' + c.fitHeightMM); else { model.removeAttribute('fit-height'); model.object3D.scale.set(1, 1, 1); model.object3D.position.set(0, 0, 0); } }
      return;
    }
    contentKey = key;
    if (contentEl) contentEl.parentNode.removeChild(contentEl);
    contentEl = S.buildContent(P, {model: urls[c.model]}, {occluderDebug: P.occluder.debug});
    var m = contentEl.querySelector('#content-model');
    if (m) m.addEventListener('model-loaded', function () {
      var mesh = m.getObject3D('mesh'), names = (mesh && mesh.animations || []).map(function (a) { return a.name; });
      var sel = $('c-clip'), cur = sel.value;
      while (sel.options.length > 2) sel.remove(2);
      names.forEach(function (n) { var o = document.createElement('option'); o.value = o.textContent = n; sel.appendChild(o); });
      sel.value = cur; if (sel.value !== cur) sel.value = '*';
      if (!names.length) $('c-clip').value = '';
    });
    anchorEl.appendChild(contentEl);
  }

  /* ---------------------------------------------------------------- */
  /* load / open / export                                              */
  /* ---------------------------------------------------------------- */

  function applyLoaded(project, newBlobs) {
    P = Object.assign(S.defaultProject(), project);
    ['bottle', 'label', 'target', 'content', 'audio', 'occluder', 'gyroHold', 'ui'].forEach(function (k) { P[k] = Object.assign(S.defaultProject()[k], project[k] || {}); });
    Object.keys(urls).forEach(function (k) { setBlob(k, null); });
    Object.keys(newBlobs).forEach(function (k) { setBlob(k, newBlobs[k]); });
    trackPoints = null;
    fillForm();
    if (blobs[P.label.image]) return useLabel(P.label.image, blobs[P.label.image], true);
    labelImg = null; refresh(); return Promise.resolve();
  }

  function loadDemo() {
    return fetch('demo-assets/project.json').then(function (r) { return r.json(); }).then(function (p) {
      var names = [p.label.image, p.target.file];
      return Promise.all(names.map(function (n) { return fetch('demo-assets/' + n).then(function (r) { return r.blob(); }); })).then(function (bs) {
        var b = {}; names.forEach(function (n, i) { b[n] = bs[i]; });
        p.target.compiledFor = [p.label.image, p.label.imageWidth, p.label.imageHeight, JSON.stringify(p.target.crop)].join('|');
        return applyLoaded(p, b);
      });
    });
  }

  function openZip(file) {
    return JSZip.loadAsync(file).then(function (zip) {
      var pj = zip.file('project.json');
      if (!pj) throw new Error('project.json not found in the zip');
      return pj.async('string').then(function (txt) {
        var p = JSON.parse(txt), names = [p.label.image, p.target.file, p.content.model, p.audio.file].filter(Boolean), b = {};
        return Promise.all(names.map(function (n) {
          var f = zip.file('assets/' + n); return f ? f.async('blob').then(function (bl) { b[n] = bl; }) : null;
        })).then(function () {
          if (b[p.target.file] && !p.target.compiledFor) p.target.compiledFor = [p.label.image, p.label.imageWidth, p.label.imageHeight, JSON.stringify(p.target.crop)].join('|');
          return applyLoaded(p, b);
        });
      });
    });
  }

  var RUNTIME = ['index.html', 'style.css', 'app.js', 'content.js', 'store.js', 'sim-camera.js', 'lib/mindar-image-aframe.prod.js', 'lib/mindar-cylinder-components.js'];
  function exportZip() {
    readForm();
    return ensureCompiled().then(function () {
      var zip = new JSZip();
      return Promise.all(RUNTIME.map(function (f) {
        return fetch('runtime/' + f).then(function (r) { if (!r.ok) throw new Error('missing runtime/' + f); return r.blob(); }).then(function (b) { zip.file(f, b); });
      })).then(function () {
        var p = JSON.parse(JSON.stringify(P));
        zip.file('project.json', JSON.stringify(p, null, 2));
        [p.label.image, p.target.file, p.content.type === 'model' ? p.content.model : '', p.audio.file].filter(Boolean).forEach(function (n) {
          if (blobs[n]) zip.file('assets/' + n, blobs[n]);
        });
        zip.file('README.txt', 'AR page exported from mindar-cylinder studio.\n\nUpload this folder to any HTTPS static host and open index.html on a phone.\n' +
          'Locally: run a static server here (for example `npx serve` or `python3 -m http.server`) and open http://localhost:<port>/?sim=1 to test with a simulated camera.\n' +
          'Re-open project.json + assets in the studio with "Open .zip" to keep editing.\n');
        return zip.generateAsync({type: 'blob'});
      }).then(function (blob) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (P.name || 'ar-site').replace(/[^\w.-]+/g, '-').toLowerCase() + '.zip';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
        toast('Exported ' + a.download);
      });
    }).catch(function (e) { toast('Export failed: ' + e.message, 6000); });
  }

  function snippet() {
    readForm();
    var d = S.derive(P);
    var content = S.buildContent(P, {model: P.content.model ? 'assets/' + P.content.model : null});
    var html =
      '<!-- head: A-Frame 1.7.0, mindar-image-aframe.prod.js (mindar-cylinder), aframe-extras 7.5.3, mindar-cylinder-components.js -->\n' +
      '<a-scene mindar-image="imageTargetSrc: assets/' + P.target.file + '; circumference: ' + fmt(d.circumferenceMM, 3) +
      '; targetWidth: ' + fmt(d.targetWidthMM, 3) + '; phase: ' + fmt(d.phaseU, 4) + '; maxTrack: 1"\n' +
      '         color-space="sRGB" renderer="colorManagement: true" vr-mode-ui="enabled: false" device-orientation-permission-ui="enabled: false">\n' +
      '  <a-camera position="0 0 0" look-controls="enabled: false"></a-camera>\n' +
      '  <a-entity mindar-image-target="targetIndex: 0"' + (P.gyroHold.enabled ? ' gyro-hold' : '') + '>\n    ' +
      content.outerHTML.replace(/></g, '>\n    <') + '\n  </a-entity>\n</a-scene>\n';
    return navigator.clipboard.writeText(html).then(function () { toast('Snippet copied to the clipboard.'); }, function () {
      var w = window.open('', '_blank'); if (w) { w.document.body.innerText = html; }
    });
  }

  function testPage(sim) {
    readForm();
    return ensureCompiled().then(function () { return STORE.save(P, blobs); }).then(function () {
      window.open('runtime/index.html?source=studio' + (sim ? '&sim=1&debug=1' : ''), '_blank');
    }).catch(function (e) { toast('Could not start the test: ' + e.message, 6000); });
  }

  /* ---------------------------------------------------------------- */
  /* wiring                                                            */
  /* ---------------------------------------------------------------- */

  // Styled file pickers (the native one shows browser-locale text).
  document.querySelectorAll('label.file input[type=file]').forEach(function (i) {
    var pick = document.createElement('span'); pick.className = 'pick'; pick.textContent = 'Choose file';
    var name = document.createElement('span'); name.className = 'fname'; name.textContent = 'none';
    i.after(pick, name);
    i.addEventListener('change', function () { name.textContent = i.files[0] ? i.files[0].name : 'none'; });
  });

  document.querySelectorAll('#panel input, #panel select, #panel textarea, #p-name').forEach(function (i) {
    if (i.type === 'file') return;
    i.addEventListener(i.type === 'range' || i.tagName === 'TEXTAREA' || i.type === 'number' || i.type === 'text' || i.type === 'url' ? 'input' : 'change', onFormChange);
  });
  $('f-label').addEventListener('change', function (e) {
    var f = e.target.files[0]; if (!f) return;
    if (P.label.image && P.label.image !== 'label.' + ext(f, 'png')) setBlob(P.label.image, null);
    useLabel('label.' + ext(f, 'png'), f, false);
  });
  $('f-model').addEventListener('change', function (e) {
    var f = e.target.files[0]; if (!f) return;
    if (P.content.model) setBlob(P.content.model, null);
    P.content.model = 'model.' + ext(f, 'glb'); P.content.type = 'model';
    if (!P.content.fitHeightMM) P.content.fitHeightMM = 100;
    if (!P.content.distanceMM) P.content.distanceMM = Math.round(S.derive(P).radiusMM + 40);
    setBlob(P.content.model, f); fillForm(); refresh();
  });
  $('f-audio').addEventListener('change', function (e) {
    var f = e.target.files[0]; if (!f) return;
    if (P.audio.file) setBlob(P.audio.file, null);
    P.audio.file = 'audio.' + ext(f, 'mp3'); setBlob(P.audio.file, f); refresh(); toast('Sound added: ' + f.name);
  });
  $('a-clear').addEventListener('click', function () { if (P.audio.file) setBlob(P.audio.file, null); P.audio.file = ''; $('f-audio').value = ''; refresh(); toast('Sound removed.'); });
  $('crop-all').addEventListener('click', function () { setCrop(0, 1); });
  $('crop-mid').addEventListener('click', function () { setCrop(0.2, 0.6); });
  $('btn-compile').addEventListener('click', function () { compile().catch(function () {}); });
  $('btn-sim').addEventListener('click', function () { testPage(true); });
  $('btn-live').addEventListener('click', function () { testPage(false); });
  $('btn-export').addEventListener('click', exportZip);
  $('btn-snippet').addEventListener('click', snippet);
  $('btn-demo').addEventListener('click', function () { loadDemo().then(function () { toast('Demo loaded.'); }); });
  $('f-open').addEventListener('change', function (e) {
    var f = e.target.files[0]; if (!f) return;
    openZip(f).then(function () { toast('Opened ' + f.name); }, function (err) { toast('Could not open: ' + err.message, 6000); });
    e.target.value = '';
  });
  document.querySelectorAll('#view-tools [data-view]').forEach(function (b) {
    b.addEventListener('click', function () {
      var v = {front: [0, 12], side: [90, 12], top: [0, 85], back: [180, 12]}[b.dataset.view];
      orbit.yaw = v[0]; orbit.pitch = v[1]; placeCamera();
    });
  });
  $('v-play').addEventListener('change', function (e) { if (e.target.checked) scene.play(); else scene.pause(); });

  window.__studio = {get project() { return P; }, get trackPoints() { return trackPoints; }, blobs: blobs, compile: compile, exportZip: exportZip, loadDemo: loadDemo, refresh: refresh};

  buildPreview();
  STORE.load().then(function (v) {
    if (v && v.project && v.project.label) return applyLoaded(v.project, v.blobs || {});
    return loadDemo();
  }).catch(function () { return loadDemo(); });
})();
