import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { addRealism, type Realism } from '@openarch3d/tour/realism';

/** A cutaway model viewer: the ceilings are hidden so the rooms can be seen from above. */
export default function Viewer3D({ url }: { url: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setError('3D graphics are off in this browser. In Chrome or Edge, open Settings, then System, turn on "Use graphics acceleration when available", and relaunch. If that does not help, update the graphics driver. Your plan is safe, and the other tabs still work.');
      return;
    }
    const onContextLost = () => setError('The 3D view stopped, usually because the computer ran short of memory. Close other programs and reload this page.');
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    element.append(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdfe8ee);
    let realism: Realism | null = null;

    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 400);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2.05;
    // It turns slowly by itself until the user takes over.
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.5;
    controls.addEventListener('start', () => {
      controls.autoRotate = false;
    });

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width === 0 || height === 0) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const drawn = renderer.getDrawingBufferSize(new THREE.Vector2());
      realism?.resize(drawn.x, drawn.y);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();

    let disposed = false;
    let frame = 0;
    let last = performance.now();
    const loop = (now = performance.now()) => {
      if (disposed) return;
      frame = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      controls.update(dt);
      realism!.update(dt, camera);
      realism!.render(camera);
    };

    new GLTFLoader().load(
      url,
      (gltf) => {
        if (disposed) return;
        const ceilings = gltf.scene.getObjectByName('ceilings');
        if (ceilings) ceilings.visible = false;
        scene.add(gltf.scene);
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const center = box.getCenter(new THREE.Vector3());
        const radius = box.getSize(new THREE.Vector3()).length() / 2;
        // Far enough back that the whole building fits, whatever the shape of the window.
        const halfHeight = (camera.fov * Math.PI) / 360;
        const halfWidth = Math.atan(Math.tan(halfHeight) * camera.aspect);
        const distance = radius / Math.sin(Math.min(halfHeight, halfWidth));
        camera.position.copy(center).addScaledVector(new THREE.Vector3(0.35, 0.85, 0.75).normalize(), distance);
        controls.target.copy(center);
        controls.maxDistance = distance * 2;
        realism = addRealism(renderer, scene, gltf.scene, { quality: 'ontouchstart' in window ? 'mobile' : 'desktop' });
        loop();
      },
      undefined,
      () => setError('The 3D model could not be loaded.'),
    );

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      realism?.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [url]);

  return (
    <>
      <div ref={host} className="viewer" />
      <span className="viewer-note">{error || 'Drag to turn. Scroll to zoom. Ceilings are hidden. Garden and curtains are illustrative.'}</span>
    </>
  );
}
