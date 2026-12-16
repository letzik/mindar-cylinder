/* Simulated camera: renders the textured virtual bottle and hands the canvas
 * stream to the tracker in place of a real camera, so a project can be tested
 * end to end without printing anything (and headless, in CI).
 *
 *   MINDARC_SIM.install({THREE, project, labelUrl, width, height})
 *   MINDARC_SIM.setPaused(bool)    freeze the camera path
 *   MINDARC_SIM.state              {t, yawDeg, elevDeg, distMM}
 *
 * Camera path: orbits +-35 deg round the bottle, 8-28 deg above the label
 * centre, 230-330 mm away, with a little hand shake. Not a physical camera
 * model (no blur, no noise beyond the background), so passing here is
 * necessary, not sufficient: test on a phone too.
 */
(function () {
  'use strict';
  var SIM = window.MINDARC_SIM = {state: {}, paused: false};

  SIM.setPaused = function (v) { SIM.paused = !!v; };

  SIM.install = function (o) {
    var THREE = o.THREE, p = o.project, S = window.MINDARC_STUDIO;
    var W = o.width || 1280, H = o.height || 720;
    var canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    var renderer = new THREE.WebGLRenderer({canvas: canvas, antialias: true});
    renderer.setSize(W, H, false);
    var scene = new THREE.Scene();
    scene.background = new THREE.Color(0x8d8a84);
    var cam = new THREE.PerspectiveCamera(55, W / H, 5, 5000);

    // A textured table so the background is not empty.
    var tc = document.createElement('canvas'); tc.width = tc.height = 512;
    var tx = tc.getContext('2d');
    tx.fillStyle = '#9b8f7d'; tx.fillRect(0, 0, 512, 512);
    for (var i = 0; i < 4000; i++) {
      tx.fillStyle = 'rgba(' + (60 + Math.random() * 80 | 0) + ',' + (50 + Math.random() * 60 | 0) + ',40,' + (Math.random() * 0.25) + ')';
      tx.fillRect(Math.random() * 512, Math.random() * 512, 2 + Math.random() * 30, 1 + Math.random() * 3);
    }
    var tt = new THREE.CanvasTexture(tc); tt.wrapS = tt.wrapT = THREE.RepeatWrapping; tt.repeat.set(6, 6);
    var table = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshStandardMaterial({map: tt, roughness: 0.9}));
    table.rotation.x = -Math.PI / 2;
    scene.add(table);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x554433, 1.6));
    var sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(300, 600, 400); scene.add(sun);

    var bottle = null;
    new THREE.TextureLoader().load(o.labelUrl, function (tex) {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      bottle = S.bottleObject(THREE, p, tex);
      scene.add(bottle);
    });

    var d = S.derive(p), t0 = performance.now(), t = 0, last = t0;
    function frame(now) {
      if (!SIM.paused) t += (now - last) / 1000;
      last = now;
      var yaw = 35 * Math.sin(t * 2 * Math.PI / 14);
      var elev = 18 + 10 * Math.sin(t * 2 * Math.PI / 9 + 1);
      var dist = 280 + 50 * Math.sin(t * 2 * Math.PI / 11 + 2);
      var y0 = d.targetCenterHeightMM;
      var a = yaw * Math.PI / 180, e = elev * Math.PI / 180;
      cam.position.set(dist * Math.cos(e) * Math.sin(a), y0 + dist * Math.sin(e), dist * Math.cos(e) * Math.cos(a));
      cam.lookAt(1.5 * Math.sin(t * 7.1), y0 + 1.5 * Math.sin(t * 5.3), 0);
      SIM.state = {t: t, yawDeg: yaw, elevDeg: elev, distMM: dist};
      renderer.render(scene, cam);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    var stream = canvas.captureStream(30);
    var md = navigator.mediaDevices || (navigator.mediaDevices = {});
    md.getUserMedia = function () { return Promise.resolve(stream); };
    md.enumerateDevices = function () { return Promise.resolve([]); };
    SIM.canvas = canvas;
    return stream;
  };
})();
