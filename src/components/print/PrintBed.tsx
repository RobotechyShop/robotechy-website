import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Focus, ZoomIn, ZoomOut } from 'lucide-react';
import { BED, fitsBed, type Model } from '@/lib/print/model';

function bedTexture() {
  const canvas = document.createElement('canvas');
  const [width, depth] = BED;
  canvas.width = (width + 12) * 6;
  canvas.height = (depth + 18) * 6;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(6, 6);
  ctx.fillStyle = '#242c33';
  ctx.fillRect(0, 0, width + 12, depth + 18);
  ctx.translate(6, 6);
  for (let x = 0; x <= width; x += 10) {
    ctx.fillStyle = x % 50 ? '#4e5961' : '#84929b';
    ctx.fillRect(x, 0, 0.38, depth);
    if (x % 50 === 0) {
      ctx.font = 'bold 3.8px monospace';
      ctx.fillText(String(x), x - 2, depth + 5);
    }
  }
  for (let y = 0; y <= depth; y += 10) {
    ctx.fillStyle = (depth - y) % 50 ? '#4e5961' : '#84929b';
    ctx.fillRect(0, y, width, 0.38);
  }
  ctx.lineWidth = 0.65;
  ctx.strokeStyle = '#e1e7e9';
  ctx.strokeRect(0, 0, width, depth);
  ctx.fillStyle = '#242c33';
  ctx.fillRect(4, depth - 15, 86, 14);
  ctx.fillStyle = '#ff792f';
  ctx.font = '900 10px sans-serif';
  ctx.fillText('PRUSA', 7, depth - 4);
  ctx.fillStyle = '#e1e7e9';
  ctx.font = 'bold 4.5px monospace';
  ctx.fillText('250 × 210 mm', 48, depth - 5);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function createView(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.maxDistance = 2000;
  controls.minDistance = 5;
  const plate = new THREE.Mesh(
    new THREE.BoxGeometry(BED[0] + 12, BED[1] + 18, 4),
    // Keep the backing plate behind the printed grid even at low depth precision.
    new THREE.MeshStandardMaterial({ color: 0x656a72, polygonOffset: true, polygonOffsetUnits: 4 })
  );
  plate.position.set(0, -3, -2.1);
  const map = bedTexture();
  const surface = new THREE.Mesh(
    new THREE.PlaneGeometry(BED[0] + 12, BED[1] + 18),
    new THREE.MeshBasicMaterial({ map })
  );
  surface.position.set(0, -3, -0.05);
  const part = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshStandardMaterial({
      side: THREE.DoubleSide,
      roughness: 0.67,
      flatShading: true,
    })
  );
  const light = new THREE.DirectionalLight(0xfff2dc, 2.3);
  light.position.set(-80, -160, 300);
  const rim = new THREE.DirectionalLight(0xd3edff, 1.6);
  rim.position.set(140, 180, 110);
  scene.add(plate, surface, part, light, rim, new THREE.HemisphereLight(0xffffff, 0x9199a8, 1.15));
  const render = () => renderer.render(scene, camera);
  let dimensions: number[] = [];
  function reset() {
    const [x = 0, y = 0, z = 0] = dimensions;
    const distance = Math.max(510, Math.hypot(x, y, z) * 1.9) / Math.min(1, camera.aspect / 1.32);
    camera.far = Math.max(5000, distance * 4);
    camera.updateProjectionMatrix();
    controls.maxDistance = distance * 3;
    controls.minDistance = Math.max(1, Math.hypot(x, y, z) / 2 + 0.1);
    controls.target.set(0, 0, z / 2);
    camera.position.set(0.48, -1, 0.92).normalize().multiplyScalar(distance).add(controls.target);
    controls.update();
    render();
  }
  const observer = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    // Leave room for the front edge of the plate without shifting the orbit pivot.
    camera.setViewOffset(w, h, 0, h * 0.065, w, h);
    reset();
  });
  observer.observe(canvas);
  controls.addEventListener('change', render);
  return {
    show(model?: Model) {
      dimensions = model?.dimensions ?? [];
      part.geometry.dispose();
      part.geometry = new THREE.BufferGeometry();
      part.visible = !!model;
      if (model) {
        part.geometry.setAttribute('position', new THREE.BufferAttribute(model.positions, 3));
      }
      reset();
    },
    setColour(colour: string) {
      part.material.color.set(colour);
      render();
    },
    zoom(factor: number) {
      camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target);
      controls.update();
    },
    reset,
    dispose() {
      observer.disconnect();
      controls.dispose();
      for (const mesh of [plate, surface, part]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      map.dispose();
      renderer.dispose();
    },
  };
}

export default function PrintBed({ model, colour }: { model?: Model; colour: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<ReturnType<typeof createView>>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    try {
      view.current = createView(canvas.current!);
    } catch {
      setUnavailable(true);
    }
    return () => view.current?.dispose();
  }, []);
  useEffect(() => view.current?.show(model), [model]);
  const previewColour = model && !fitsBed(model) ? '#ff6447' : colour;
  useEffect(() => view.current?.setColour(previewColour), [previewColour]);
  if (unavailable)
    return (
      <p className="p-10 text-center text-sm text-white">
        Enable WebGL 2 for the interactive preview. Size checks and quotes still work.
      </p>
    );
  return (
    <>
      <canvas
        ref={canvas}
        className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing"
        aria-label="Prusa print bed. Drag to orbit and scroll or pinch to zoom."
      />
      <div className="absolute right-3 top-3 flex rounded-lg bg-black/30 text-white border border-white/15">
        {[
          { title: 'Zoom in', Icon: ZoomIn, action: () => view.current?.zoom(0.75) },
          { title: 'Zoom out', Icon: ZoomOut, action: () => view.current?.zoom(1.33) },
          { title: 'Reset view', Icon: Focus, action: () => view.current?.reset() },
        ].map(({ title, Icon, action }) => (
          <button
            type="button"
            key={title}
            aria-label={title}
            title={title}
            onClick={action}
            className="p-2.5 hover:text-primary"
          >
            <Icon size={17} />
          </button>
        ))}
      </div>
    </>
  );
}
