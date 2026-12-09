import {
  ACESFilmicToneMapping,
  AmbientLight,
  CanvasTexture,
  CylinderGeometry,
  DirectionalLight,
  Group,
  HemisphereLight,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PCFShadowMap,
  PlaneGeometry,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  WebGLRenderer,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

function makeLabel() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const context = canvas.getContext('2d');
  if (!context) return undefined;

  context.fillStyle = '#fff0d6';
  context.fillRect(0, 0, 256, 192);
  context.fillStyle = '#201721';
  context.font = 'bold 38px system-ui';
  context.fillText('Ship Dễ', 22, 58);
  const strokes = [3, 7, 4, 10, 6, 3, 6, 9, 3, 4, 8, 5, 4, 7, 3, 9, 5, 4, 7, 4];
  let x = 24;
  for (const width of strokes) {
    context.fillRect(x, 85, width, 68);
    x += width + 4;
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export interface AuthBrandSceneHandle {
  /** Rendering runs only while active (tab visible and the stage on screen). */
  setActive(active: boolean): void;
  dispose(): void;
}

/**
 * Renders on demand: a 3.6 s settle after mount, then only while the pointer moves.
 * The caller passes a WebGL2 context it already probed on this canvas.
 */
export function mountAuthBrandScene(
  canvas: HTMLCanvasElement,
  context: WebGL2RenderingContext,
  container: HTMLElement,
  onFirstFrame: () => void
): AuthBrandSceneHandle {
  const renderer = new WebGLRenderer({ canvas, context, antialias: true, alpha: true });
  renderer.setClearColor(0, 0);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));

  const scene = new Scene();
  const camera = new OrthographicCamera(-3.4, 3.4, 2.3, -2.3, 0.1, 40);
  camera.zoom = 0.94;
  camera.position.set(5.8, 4.2, 9);
  camera.lookAt(0, -0.15, 0);

  scene.add(new HemisphereLight(0xfff0d8, 0x552e35, 2));
  scene.add(new AmbientLight(0xffdfc7, 0.35));
  const key = new DirectionalLight(0xffead4, 3.6);
  key.position.set(-3.5, 6, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -4;
  key.shadow.camera.right = 4;
  key.shadow.camera.top = 4;
  key.shadow.camera.bottom = -4;
  key.shadow.normalBias = 0.035;
  scene.add(key);
  const rim = new DirectionalLight(0x64ffe9, 3.2);
  rim.position.set(5, 3, -4);
  scene.add(rim);

  const orange = new MeshStandardMaterial({ color: 0xff5b22, roughness: 0.41, metalness: 0.08 });
  const cream = new MeshStandardMaterial({ color: 0xffdeab, roughness: 0.52 });
  const ink = new MeshStandardMaterial({ color: 0x0b2837, roughness: 0.4, metalness: 0.3 });
  const bronze = new MeshStandardMaterial({ color: 0x246269, roughness: 0.42, metalness: 0.24 });
  const route = new MeshBasicMaterial({ color: 0x75edd8 });
  const routeDim = new MeshBasicMaterial({ color: 0x46a59b, transparent: true, opacity: 0.32 });
  const routeWarm = new MeshBasicMaterial({ color: 0xffd19a });
  const labelTexture = makeLabel();
  const labelMaterial = new MeshBasicMaterial({ color: 0xfff0d6, map: labelTexture ?? null });
  const parcel = new Group();
  const box = new Mesh(new RoundedBoxGeometry(2.45, 1.92, 2.05, 4, 0.18), orange);
  box.castShadow = true;
  parcel.add(box);
  const topTape = new Mesh(new RoundedBoxGeometry(0.5, 0.075, 2.04, 3, 0.035), cream);
  topTape.position.set(0.36, 0.96, 0);
  parcel.add(topTape);
  const frontTape = new Mesh(new RoundedBoxGeometry(0.5, 1.8, 0.068, 3, 0.031), cream);
  frontTape.position.set(0.36, 0, 1.024);
  parcel.add(frontTape);
  const label = new Mesh(new PlaneGeometry(0.95, 0.72), labelMaterial);
  label.position.set(-0.52, -0.12, 1.034);
  label.rotation.z = 0.05;
  parcel.add(label);
  scene.add(parcel);

  const base = new Mesh(new CylinderGeometry(1.91, 2.06, 0.29, 72), ink);
  base.position.y = -1.79;
  base.castShadow = true;
  base.receiveShadow = true;
  scene.add(base);
  const deck = new Mesh(new CylinderGeometry(1.9, 1.91, 0.085, 72), bronze);
  deck.position.y = -1.61;
  deck.receiveShadow = true;
  scene.add(deck);
  const trackRadius = 2.66;
  const trackHeight = -0.64;
  const track = new Mesh(new TorusGeometry(trackRadius, 0.012, 6, 96), routeDim);
  const trace = new Mesh(new TorusGeometry(trackRadius, 0.023, 8, 72, 3.7), route);
  for (const ring of [track, trace]) {
    ring.rotation.x = Math.PI / 2;
    ring.position.y = trackHeight;
    scene.add(ring);
  }
  trace.rotation.z = -1.14;
  const rimLine = new Mesh(new TorusGeometry(1.88, 0.012, 8, 72), route);
  rimLine.rotation.x = Math.PI / 2;
  rimLine.position.y = -1.565;
  scene.add(rimLine);
  for (const angle of [-1.14, 0.22, 2.56]) {
    const marker = new Mesh(new SphereGeometry(0.065, 12, 8), route);
    marker.position.set(Math.cos(angle) * trackRadius, trackHeight, Math.sin(angle) * trackRadius);
    scene.add(marker);
  }
  const node = new Mesh(new SphereGeometry(0.128, 20, 14), routeWarm);
  const nodeHalo = new Mesh(
    new SphereGeometry(0.21, 20, 14),
    new MeshBasicMaterial({
      color: 0xffad70,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
    })
  );
  scene.add(node, nodeHalo);

  let frame = 0;
  let active = true;
  let painted = false;
  let pointerX = 0;
  let pointerY = 0;
  let tiltX = 0;
  let tiltY = 0;
  const start = performance.now();
  const draw = (time: number) => {
    frame = 0;
    const elapsed = Math.max(0, Math.min((time - start) / 3600, 1));
    const settle = (1 - elapsed) ** 3;
    tiltX += (pointerY - tiltX) * 0.12;
    tiltY += (pointerX - tiltY) * 0.12;
    parcel.rotation.set(-0.13 + tiltX * 0.28, -0.16 - settle * 0.56 + tiltY * 0.7, -0.12);
    parcel.position.y = 0.24 + settle * 0.28;
    const phase = -1.14 + (1 - settle) * 2.32 + tiltY * 0.72;
    node.position.set(Math.cos(phase) * trackRadius, trackHeight, Math.sin(phase) * trackRadius);
    nodeHalo.position.copy(node.position);
    renderer.render(scene, camera);
    if (!painted) {
      painted = true;
      onFirstFrame();
    }
    if (elapsed < 1 || Math.abs(pointerX - tiltY) + Math.abs(pointerY - tiltX) > 0.001) {
      schedule();
    }
  };
  function schedule() {
    if (active && !frame) frame = requestAnimationFrame(draw);
  }
  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    const halfHeight = (3.4 * height) / width;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    schedule();
  }
  function move(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    const bounds = container.getBoundingClientRect();
    pointerX = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
    pointerY = ((event.clientY - bounds.top) / bounds.height) * 2 - 1;
    schedule();
  }
  function reset() {
    pointerX = 0;
    pointerY = 0;
    schedule();
  }

  const sizeObserver = new ResizeObserver(resize);
  sizeObserver.observe(container);
  container.addEventListener('pointermove', move);
  container.addEventListener('pointerleave', reset);
  resize();

  function setActive(next: boolean) {
    active = next;
    if (active) {
      schedule();
    } else if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }

  function dispose() {
    active = false;
    sizeObserver.disconnect();
    container.removeEventListener('pointermove', move);
    container.removeEventListener('pointerleave', reset);
    cancelAnimationFrame(frame);
    const materials = new Set<Material>();
    scene.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      object.geometry.dispose();
      materials.add(object.material as Material);
    });
    for (const material of materials) material.dispose();
    labelTexture?.dispose();
    key.shadow.dispose();
    renderer.dispose();
    // Release the GPU context now instead of waiting for garbage collection.
    renderer.forceContextLoss();
  }

  return { setActive, dispose };
}
