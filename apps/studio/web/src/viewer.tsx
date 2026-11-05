import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/** A cutaway model viewer: the ceilings are hidden so the rooms can be seen from above. */
export default function Viewer3D({ url }: { url: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    element.append(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xe7ebee);
    scene.add(new THREE.HemisphereLight(0xffffff, 0xd6d2ca, 1.8));
    const key = new THREE.DirectionalLight(0xfff4e6, 1.4);
    key.position.set(6, 12, 5);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xe6efff, 0.5);
    fill.position.set(-6, 6, -5);
    scene.add(fill);

    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 400);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2.05;

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width === 0 || height === 0) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();

    let disposed = false;
    let frame = 0;
    const loop = () => {
      if (disposed) return;
      frame = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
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
        const size = box.getSize(new THREE.Vector3()).length();
        camera.position.set(center.x + size * 0.35, center.y + size * 0.85, center.z + size * 0.75);
        controls.target.copy(center);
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
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [url]);

  return (
    <>
      <div ref={host} className="viewer" />
      <span className="viewer-note">{error || 'Drag to turn. Scroll to zoom. Ceilings are hidden.'}</span>
    </>
  );
}
