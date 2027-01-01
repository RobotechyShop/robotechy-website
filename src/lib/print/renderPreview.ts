import * as THREE from 'three';
import type { Model } from './model';
import { previewUri } from './preview';

// Canvas encoders can add ICC profiles or other application segments.
// Drop them at the source before applying the same bounds as the reader.
function stripMetadata(url: string) {
  const bytes = atob(url.split(',')[1]);
  let i = 2;
  while (bytes.charCodeAt(i) === 255) {
    const code = bytes.charCodeAt(i + 1);
    if (code < 224 || code > 239) break;
    const size = bytes.charCodeAt(i + 2) * 256 + bytes.charCodeAt(i + 3);
    if (size < 2 || i + size + 2 > bytes.length) return;
    i += size + 2;
  }
  return btoa(bytes.slice(0, 2) + bytes.slice(i));
}

// Draw just the submitted geometry. Browser chrome, labels, the viewport's
// zoom level and imported STL metadata never become part of the preview.
export function renderPreview(model: Model, colour: string) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  const geometry = new THREE.BufferGeometry();
  const material = new THREE.MeshStandardMaterial({
    color: colour,
    side: THREE.DoubleSide,
    flatShading: true,
    roughness: 0.62,
  });
  try {
    renderer.setSize(256, 192, false);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#52606f');
    geometry.setAttribute('position', new THREE.BufferAttribute(model.positions, 3));
    const part = new THREE.Mesh(geometry, material);
    part.position.z = -model.dimensions[2] / 2;
    const key = new THREE.DirectionalLight(0xfff6e9, 2.6);
    key.position.set(-2, -3, 5);
    const rim = new THREE.DirectionalLight(0xd3edff, 1.8);
    rim.position.set(2, 3, 1);
    scene.add(part, key, rim, new THREE.HemisphereLight(0xffffff, 0x9199a8, 1.1));

    const radius = Math.hypot(...model.dimensions) / 2;
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 5 * radius);
    camera.up.set(0, 0, 1);
    camera.position.set(0.65, -1, 0.65).setLength(3 * radius);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const bounds = new THREE.Box3().setFromObject(part).applyMatrix4(camera.matrixWorldInverse);
    const extent = bounds.getSize(new THREE.Vector3());
    camera.zoom = 1.8 / Math.max(extent.y, extent.x * 0.75);
    camera.right = 4 / 3;
    camera.left = -4 / 3;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    if (renderer.getContext().isContextLost()) return;
    for (const quality of [0.8, 0.55, 0.32]) {
      const data = stripMetadata(renderer.domElement.toDataURL('image/jpeg', quality));
      if (previewUri(data)) return data;
    }
  } finally {
    geometry.dispose();
    material.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
