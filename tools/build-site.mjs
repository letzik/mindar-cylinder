// Assemble the static site (studio + demo) into site/ from the built bundle.
//   npm run build && node tools/build-site.mjs
// Layout:
//   site/index.html          landing page
//   site/studio/             the setup tool (runtime/ inside it is the AR page)
//   site/demo/               the demo project as an exported AR page
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'site');
const bundle = path.join(root, 'dist', 'mindar-image-aframe.prod.js');
const components = path.join(root, 'components', 'mindar-cylinder-components.js');
if (!fs.existsSync(bundle)) {
  console.error('dist/mindar-image-aframe.prod.js missing: run `npm run build` first');
  process.exit(1);
}

fs.rmSync(out, {recursive: true, force: true});
fs.mkdirSync(out, {recursive: true});

// Studio, with the runtime's lib/ filled in.
fs.cpSync(path.join(root, 'tools', 'studio'), path.join(out, 'studio'), {recursive: true});
const lib = path.join(out, 'studio', 'runtime', 'lib');
fs.mkdirSync(lib, {recursive: true});
fs.copyFileSync(bundle, path.join(lib, 'mindar-image-aframe.prod.js'));
fs.copyFileSync(components, path.join(lib, 'mindar-cylinder-components.js'));
fs.cpSync(path.join(root, 'examples', 'cylinder-demo', 'assets'), path.join(out, 'studio', 'demo-assets'), {recursive: true});
fs.copyFileSync(path.join(root, 'examples', 'cylinder-demo', 'project.json'), path.join(out, 'studio', 'demo-assets', 'project.json'));

// Demo = the runtime + project.json + assets, exactly what the studio exports.
fs.cpSync(path.join(out, 'studio', 'runtime'), path.join(out, 'demo'), {recursive: true});
fs.copyFileSync(path.join(root, 'examples', 'cylinder-demo', 'project.json'), path.join(out, 'demo', 'project.json'));
fs.cpSync(path.join(root, 'examples', 'cylinder-demo', 'assets'), path.join(out, 'demo', 'assets'), {recursive: true});

fs.copyFileSync(path.join(root, 'tools', 'site-index.html'), path.join(out, 'index.html'));
// Landing page assets: screenshots, the printable label, the two scripts.
fs.cpSync(path.join(root, 'docs', 'img'), path.join(out, 'img'), {recursive: true});
const dl = path.join(out, 'download');
fs.mkdirSync(dl, {recursive: true});
fs.copyFileSync(path.join(root, 'examples', 'cylinder-demo', 'assets', 'demo-label-a4.pdf'), path.join(dl, 'demo-label-a4.pdf'));
fs.copyFileSync(bundle, path.join(dl, 'mindar-image-aframe.prod.js'));
fs.copyFileSync(components, path.join(dl, 'mindar-cylinder-components.js'));
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log('site/ ready:', fs.readdirSync(out).join(', '));
