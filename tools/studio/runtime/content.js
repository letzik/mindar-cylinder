/* Shared by the studio preview and the exported AR page: turns a project
 * description into A-Frame entities. Classic script, no build step.
 *
 *   MINDARC_STUDIO.derive(project)        -> calibration numbers
 *   MINDARC_STUDIO.buildContent(project, urls) -> <a-entity cylinder-space ...>
 *
 * `urls` maps project asset names to URLs ({model, audio}); the audio element
 * itself is created by the caller (it must live in the page for iOS unlock).
 */
(function () {
  'use strict';
  var S = window.MINDARC_STUDIO = window.MINDARC_STUDIO || {};

  S.defaultProject = function () {
    return {
      version: 1,
      name: 'My bottle',
      bottle: {circumferenceMM: 207.3, heightMM: 115, profile: ''},
      label: {image: 'label.png', widthMM: 200, heightMM: 90, bottomMM: 12, imageWidth: 0, imageHeight: 0},
      // crop in label-image pixels; phase = target column at phi 0 (0..1 across the crop)
      target: {file: 'target.mind', crop: null, phase: 0.5, maxWidth: 1200},
      content: {
        type: 'demo',              // 'demo' | 'model'
        model: '',                 // asset name of the GLB
        angleDeg: 0,               // around the bottle from the front column, + = to the right
        distanceMM: 0,             // from the bottle axis
        heightMM: 0,               // above the bottle base
        rotationDeg: 0,            // turn of the model itself
        fitHeightMM: 0,            // 0 = keep model size and use `scale`
        scale: 1,
        clip: '*',
        loop: 'repeat'
      },
      audio: {file: '', offset: 0},
      occluder: {enabled: true, debug: false},
      gyroHold: {enabled: true},
      tapUrl: '',
      ui: {title: 'AR experience', start: 'Start AR', scan: 'Point your camera at the label'}
    };
  };

  // Calibration numbers derived from the project (all mm).
  S.derive = function (p) {
    var L = p.label, crop = p.target.crop || {x: 0, y: 0, w: L.imageWidth || 1, h: L.imageHeight || 1};
    var iw = L.imageWidth || crop.w, ih = L.imageHeight || crop.h;
    var mmPerPx = L.widthMM / iw;
    var targetWidthMM = crop.w * mmPerPx;
    var centerHeightMM = L.bottomMM + (1 - (crop.y + crop.h / 2) / ih) * L.heightMM;
    var C = p.bottle.circumferenceMM;
    return {
      circumferenceMM: C,
      radiusMM: C / (2 * Math.PI),
      targetWidthMM: targetWidthMM,
      targetHeightMM: crop.h * mmPerPx * (L.heightMM / (ih * mmPerPx)),
      targetCenterHeightMM: centerHeightMM,
      phaseU: p.target.phase,
      targetArcDeg: targetWidthMM / C * 360,
      labelArcDeg: L.widthMM / C * 360,
      // label-image u (0..1) of the phi = 0 column
      frontU: (crop.x + p.target.phase * crop.w) / iw
    };
  };

  function el(tag, attrs, parent) {
    var e = document.createElement(tag);
    for (var k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  S.el = el;

  // Demo content: three gems orbiting the bottle (shows occlusion) and a sign.
  function demoContent(parent, R) {
    var orbit = el('a-entity', {animation: 'property: rotation; from: 0 0 0; to: 0 360 0; dur: 9000; loop: true; easing: linear'}, parent);
    var colours = ['#e85d3f', '#f4c842', '#2e86ab'];
    for (var i = 0; i < 3; i++) {
      var a = i * 120 * Math.PI / 180, r = R + 28;
      el('a-octahedron', {
        radius: 9, color: colours[i], metalness: 0.3, roughness: 0.35,
        position: (r * Math.sin(a)).toFixed(2) + ' ' + (60 + i * 18) + ' ' + (r * Math.cos(a)).toFixed(2),
        animation: 'property: rotation; to: 0 360 0; dur: ' + (2000 + i * 500) + '; loop: true; easing: linear'
      }, orbit);
    }
    var sign = el('a-entity', {position: '0 0 ' + (R + 6).toFixed(2)}, parent);
    el('a-box', {width: 2, height: 40, depth: 2, color: '#5b4636', position: '0 20 0'}, sign);
    el('a-plane', {width: 46, height: 20, color: '#f7f0e4', position: '0 46 0', side: 'double'}, sign);
    el('a-text', {value: 'Hello!', align: 'center', color: '#12202f', width: 120, position: '0 46 0.6'}, sign);
  }

  // Profile pairs [heightMM, radiusMM] for the bottle body (plain cylinder if empty).
  S.profilePoints = function (p) {
    var pts = window.MINDARC && MINDARC.parseProfile ? MINDARC.parseProfile(p.bottle.profile) : null;
    if (!pts) { var r = p.bottle.circumferenceMM / (2 * Math.PI); pts = [[0, r], [p.bottle.heightMM, r]]; }
    return pts;
  };

  /* A THREE.Group modelling the physical bottle in millimetres: base at y = 0,
   * axis on Y, the label's phi = 0 column facing +Z, label texture wrapped
   * exactly as the tracker assumes. Used by the studio preview and the
   * simulated camera. `glass` = body colour. */
  S.bottleObject = function (THREE, p, labelTexture, glass) {
    var d = S.derive(p), g = new THREE.Group();
    var pts = S.profilePoints(p).map(function (q) { return new THREE.Vector2(q[1] * 0.995, q[0]); });
    pts.unshift(new THREE.Vector2(0.01, pts[0].y));
    pts.push(new THREE.Vector2(0.01, pts[pts.length - 1].y));
    var body = new THREE.Mesh(new THREE.LatheGeometry(pts, 64),
      new THREE.MeshStandardMaterial({color: glass || 0x6b4a2a, roughness: 0.25, metalness: 0.1}));
    g.add(body);
    if (labelTexture) {
      var arc = d.labelArcDeg * Math.PI / 180;
      var geo = new THREE.CylinderGeometry(d.radiusMM + 0.15, d.radiusMM + 0.15, p.label.heightMM, 128, 1, true,
        -d.frontU * arc, arc);
      var mat = new THREE.MeshStandardMaterial({map: labelTexture, roughness: 0.6, side: THREE.DoubleSide});
      var band = new THREE.Mesh(geo, mat);
      band.position.y = p.label.bottomMM + p.label.heightMM / 2;
      g.add(band);
    }
    return g;
  };

  // urls: {model: <url of the GLB>} ; options: {occluderDebug: bool}
  S.buildContent = function (p, urls, options) {
    options = options || {};
    var d = S.derive(p), c = p.content;
    var root = el('a-entity', {'cylinder-space': 'targetCenterHeight: ' + d.targetCenterHeightMM.toFixed(3)});
    if (p.occluder.enabled || options.occluderDebug) {
      el('a-entity', {
        id: 'bottle-occluder',
        'cylinder-occluder': 'profile: ' + (p.bottle.profile || '') + '; height: ' + p.bottle.heightMM +
          '; debug: ' + !!(p.occluder.debug || options.occluderDebug)
      }, root);
    }
    if (c.type === 'demo') {
      demoContent(root, d.radiusMM);
      return root;
    }
    // Model placement: turn round the axis, move out, lift, then turn the model.
    var around = el('a-entity', {id: 'content-around', rotation: '0 ' + (c.angleDeg || 0) + ' 0'}, root);
    var spot = el('a-entity', {id: 'content-spot', position: '0 ' + (c.heightMM || 0) + ' ' + (c.distanceMM || 0), rotation: '0 ' + (c.rotationDeg || 0) + ' 0'}, around);
    if (urls && urls.model) {
      var holder = el('a-entity', {id: 'content-scale', scale: c.fitHeightMM > 0 ? '1 1 1' : [c.scale, c.scale, c.scale].join(' ')}, spot);
      var attrs = {id: 'content-model', 'gltf-model': 'url(' + urls.model + ')'};
      if (c.fitHeightMM > 0) attrs['fit-height'] = 'height: ' + c.fitHeightMM;
      if (c.clip) attrs['animation-mixer'] = 'clip: ' + c.clip + '; loop: ' + (c.loop || 'repeat');
      el('a-entity', attrs, holder);
    }
    return root;
  };
})();
