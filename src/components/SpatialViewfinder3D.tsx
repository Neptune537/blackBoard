import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Box, ChevronDown, ChevronUp, Compass, Eye, Move, User } from 'lucide-react';
import {
  buildBlackboardEasel,
  buildCadPedestalAndModel,
  buildGameAvatar,
  createContactShadowTexture,
  createStudioFloorTexture,
  type AvatarRig,
} from '../three/avatarBuilder';
import type { AvatarUser, GenerativeCadCard } from '../types/blackboard';

type CameraPresetId = 'overview' | 'blackboard' | 'cad' | 'avatar';

interface SpatialViewfinder3DProps {
  avatars: AvatarUser[];
  selfAvatarId: string;
  activeCadCard: GenerativeCadCard | null;
  initialPreset?: CameraPresetId;
  sourceCanvas: HTMLCanvasElement | null;
  onMoveSelfAvatar: (x: number, z: number, rotationY: number) => void;
  onReturnToBoard: () => void;
}

const CAMERA_PRESETS: Record<
  CameraPresetId,
  { label: string; pos: [number, number, number]; target: [number, number, number] }
> = {
  overview: { label: 'Studio Overview', pos: [0.4, 4.4, 8.2], target: [0.4, 1.35, -1.2] },
  blackboard: { label: 'Blackboard', pos: [0, 2.35, 1.8], target: [0, 2.05, -4.2] },
  cad: { label: 'CAD Pedestal', pos: [5.6, 2.4, 0.9], target: [3.4, 1.45, -1.6] },
  avatar: { label: 'My Avatar', pos: [0, 3.2, 5.2], target: [0, 1.1, 1.8] },
};

// Reusable math helpers outside render loop (zero GC)
const _camGoal = new THREE.Vector3();
const _targetGoal = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _pointer = new THREE.Vector2();

function detectSoftwareWebGL(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export const SpatialViewfinder3D: React.FC<SpatialViewfinder3DProps> = ({
  avatars,
  selfAvatarId,
  activeCadCard,
  initialPreset = 'overview',
  sourceCanvas,
  onMoveSelfAvatar,
  onReturnToBoard,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [preset, setPreset] = useState<CameraPresetId>(initialPreset);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  // Refs synced to Three.js scene without ever recreating WebGLRenderer
  const avatarsRef = useRef<AvatarUser[]>(avatars);
  const selfIdRef = useRef<string>(selfAvatarId);
  const cadCardRef = useRef<GenerativeCadCard | null>(activeCadCard);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(sourceCanvas);
  const onMoveRef = useRef(onMoveSelfAvatar);
  const presetRef = useRef<CameraPresetId>(initialPreset);
  const cameraAnimatingRef = useRef(true);
  const cadRebuildFlagRef = useRef(false);

  useEffect(() => {
    avatarsRef.current = avatars;
  }, [avatars]);

  useEffect(() => {
    selfIdRef.current = selfAvatarId;
  }, [selfAvatarId]);

  useEffect(() => {
    sourceCanvasRef.current = sourceCanvas;
  }, [sourceCanvas]);

  useEffect(() => {
    onMoveRef.current = onMoveSelfAvatar;
  }, [onMoveSelfAvatar]);

  useEffect(() => {
    cadCardRef.current = activeCadCard;
    cadRebuildFlagRef.current = true;
  }, [activeCadCard]);

  useEffect(() => {
    setPreset(initialPreset);
    presetRef.current = initialPreset;
    cameraAnimatingRef.current = true;
  }, [initialPreset]);

  const selectPreset = (next: CameraPresetId) => {
    setPreset(next);
    presetRef.current = next;
    cameraAnimatingRef.current = true;
  };

  // Keyboard shortcut H to toggle Cinema / Zen mode dock
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglUnavailable(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth || 1000, container.clientHeight || 620);
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglUnavailable(true);
    };
    const onContextRestored = () => setWebglUnavailable(false);
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0f17);
    scene.fog = new THREE.FogExp2(0x0b0f17, 0.032);

    // Studio IBL reflections via RoomEnvironment (all devices)
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(
      46,
      (container.clientWidth || 1000) / Math.max(1, container.clientHeight || 620),
      0.1,
      120,
    );
    const initialPreset = CAMERA_PRESETS[presetRef.current];
    camera.position.set(...initialPreset.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...initialPreset.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI / 2.06;
    controls.minDistance = 2.4;
    controls.maxDistance = 16;
    controls.update();

    controls.addEventListener('start', () => {
      cameraAnimatingRef.current = false;
    });

    // Warm/Cool 3-Point Studio Lighting Rig
    const hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x161f2e, 0.95);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff4e6, 1.8);
    keyLight.position.set(6, 11, 7);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 32;
    keyLight.shadow.camera.left = -9;
    keyLight.shadow.camera.right = 9;
    keyLight.shadow.camera.top = 9;
    keyLight.shadow.camera.bottom = -9;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.7);
    rimLight.position.set(-7, 5, -7);
    scene.add(rimLight);

    // Architectural studio floor
    const floorTex = createStudioFloorTexture(renderer.capabilities.getMaxAnisotropy());
    const floorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(42, 42),
      new THREE.MeshStandardMaterial({
        map: floorTex,
        color: 0xffffff,
        roughness: 0.78,
        metalness: 0.15,
      }),
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.receiveShadow = true;
    scene.add(floorMesh);

    // Architectural ceiling skylight ribs for spatial scale
    const beamMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.55,
      metalness: 0.5,
    });
    for (let z = -6; z <= 4; z += 5) {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(14, 0.14, 0.18), beamMat);
      beam.position.set(0, 5.2, z);
      scene.add(beam);
    }

    const contactShadowTex = createContactShadowTexture();

    // Offscreen mirror canvas for 3D Blackboard Easel texture
    const mirrorCanvas = document.createElement('canvas');
    mirrorCanvas.width = 960;
    mirrorCanvas.height = 600;
    const mirrorCtx = mirrorCanvas.getContext('2d')!;
    mirrorCtx.fillStyle = '#0F1520';
    mirrorCtx.fillRect(0, 0, 960, 600);
    mirrorCtx.fillStyle = '#E2E8F0';
    mirrorCtx.font = '600 32px "Plus Jakarta Sans", sans-serif';
    mirrorCtx.fillText('Blackboard Live Sync Surface', 64, 110);
    mirrorCtx.fillStyle = '#60A5FA';
    mirrorCtx.font = '400 22px "DM Sans", sans-serif';
    mirrorCtx.fillText('Draw on the 2D Board to stream annotations into 3D space', 64, 160);

    const boardTexture = new THREE.CanvasTexture(mirrorCanvas);
    boardTexture.colorSpace = THREE.SRGBColorSpace;
    boardTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();

    const easel = buildBlackboardEasel(boardTexture);
    scene.add(easel);

    // CAD Pedestal & Model
    let cadAssembly = buildCadPedestalAndModel(cadCardRef.current, contactShadowTex);
    scene.add(cadAssembly.group);

    // Dynamic 3D Avatar Rigs Registry
    const avatarRigs = new Map<string, AvatarRig>();
    const syncAvatarRigs = () => {
      const list = avatarsRef.current;
      const seen = new Set<string>();
      for (const user of list) {
        seen.add(user.id);
        let rig = avatarRigs.get(user.id);
        if (!rig) {
          rig = buildGameAvatar(user, contactShadowTex);
          scene.add(rig.root);
          avatarRigs.set(user.id, rig);
        }
      }
      for (const [id, rig] of avatarRigs.entries()) {
        if (!seen.has(id)) {
          scene.remove(rig.root);
          avatarRigs.delete(id);
        }
      }
    };
    syncAvatarRigs();

    // Click-to-walk on studio floor
    let walkGoal: { x: number; z: number } | null = null;
    const onCanvasClick = (event: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_pointer, camera);
      const hits = _raycaster.intersectObject(floorMesh, false);
      if (hits.length > 0) {
        const p = hits[0].point;
        const cx = Math.max(-5.5, Math.min(5.5, p.x));
        const cz = Math.max(-2.6, Math.min(4.8, p.z));
        walkGoal = { x: cx, z: cz };
      }
    };
    renderer.domElement.addEventListener('dblclick', onCanvasClick);

    // WASD / Arrow keyboard walking for self avatar
    const keys: Record<string, boolean> = {};
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      keys[e.code] = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keys[e.code] = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    // ResizeObserver for crisp container fitting
    const ro = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    ro.observe(container);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    let disposed = false;
    let frameId = 0;
    let lastTime = performance.now();
    let lastEmit = 0;
    let lastMirrorCopy = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.08, (now - lastTime) / 1000);
      lastTime = now;
      const elapsed = now * 0.001;

      // Sync mirrored 2D blackboard texture every ~400ms
      if (sourceCanvasRef.current && now - lastMirrorCopy > 400) {
        lastMirrorCopy = now;
        try {
          mirrorCtx.drawImage(sourceCanvasRef.current, 0, 0, 960, 600);
          boardTexture.needsUpdate = true;
        } catch {
          // Ignore tainted canvas if any
        }
      }

      // Rebuild CAD model if user selected a different CAD Generative Card
      if (cadRebuildFlagRef.current) {
        cadRebuildFlagRef.current = false;
        scene.remove(cadAssembly.group);
        cadAssembly = buildCadPedestalAndModel(cadCardRef.current, contactShadowTex);
        scene.add(cadAssembly.group);
      }

      // Rotate CAD preview smoothly
      cadAssembly.modelPivot.rotation.y += dt * 0.55;
      cadAssembly.modelPivot.position.y = 1.48 + Math.sin(elapsed * 2.1) * 0.05;

      // Keep avatar rigs in sync with state
      syncAvatarRigs();

      // Handle self avatar keyboard or click-to-walk movement
      const selfRig = avatarRigs.get(selfIdRef.current);
      if (selfRig) {
        let moveX = 0;
        let moveZ = 0;
        if (keys['KeyW'] || keys['ArrowUp']) moveZ -= 1;
        if (keys['KeyS'] || keys['ArrowDown']) moveZ += 1;
        if (keys['KeyA'] || keys['ArrowLeft']) moveX -= 1;
        if (keys['KeyD'] || keys['ArrowRight']) moveX += 1;

        if (moveX !== 0 || moveZ !== 0) {
          walkGoal = null;
          const len = Math.hypot(moveX, moveZ);
          const speed = 3.2;
          selfRig.root.position.x = Math.max(
            -5.5,
            Math.min(5.5, selfRig.root.position.x + (moveX / len) * speed * dt),
          );
          selfRig.root.position.z = Math.max(
            -2.6,
            Math.min(4.8, selfRig.root.position.z + (moveZ / len) * speed * dt),
          );
          const targetRot = Math.atan2(moveX, moveZ);
          selfRig.root.rotation.y = THREE.MathUtils.damp(
            selfRig.root.rotation.y,
            targetRot,
            10,
            dt,
          );
          if (now - lastEmit > 160) {
            lastEmit = now;
            onMoveRef.current(
              Number(selfRig.root.position.x.toFixed(2)),
              Number(selfRig.root.position.z.toFixed(2)),
              Number(selfRig.root.rotation.y.toFixed(2)),
            );
          }
        } else if (walkGoal) {
          const dx = walkGoal.x - selfRig.root.position.x;
          const dz = walkGoal.z - selfRig.root.position.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 0.12) {
            walkGoal = null;
          } else {
            const step = Math.min(dist, 3.0 * dt);
            selfRig.root.position.x += (dx / dist) * step;
            selfRig.root.position.z += (dz / dist) * step;
            selfRig.root.rotation.y = Math.atan2(dx, dz);
            if (now - lastEmit > 180) {
              lastEmit = now;
              onMoveRef.current(
                Number(selfRig.root.position.x.toFixed(2)),
                Number(selfRig.root.position.z.toFixed(2)),
                Number(selfRig.root.rotation.y.toFixed(2)),
              );
            }
          }
        }
      }

      // Animate all avatars (smooth interpolation for peers + breathing/hovering)
      for (const user of avatarsRef.current) {
        const rig = avatarRigs.get(user.id);
        if (!rig) continue;

        if (user.id !== selfIdRef.current) {
          rig.root.position.x = THREE.MathUtils.damp(rig.root.position.x, user.x, 7, dt);
          rig.root.position.z = THREE.MathUtils.damp(rig.root.position.z, user.z, 7, dt);
          rig.root.rotation.y = THREE.MathUtils.damp(rig.root.rotation.y, user.rotationY, 7, dt);
        }

        if (rig.isJarvis) {
          rig.bodyGroup.position.y = 1.48 + Math.sin(elapsed * 2.2) * 0.09;
          if (rig.outerGimbal) {
            rig.outerGimbal.rotation.y += dt * 0.9;
            rig.outerGimbal.rotation.x += dt * 0.35;
          }
          if (rig.innerGimbal) {
            rig.innerGimbal.rotation.z -= dt * 1.25;
          }
        } else {
          // Subtle idle breathing & stylus sketching motion
          rig.bodyGroup.position.y = Math.sin(elapsed * 2.4 + user.x) * 0.025;
          rig.rightArm.rotation.x = -0.45 + Math.sin(elapsed * 3.1 + user.z) * 0.12;
        }
      }

      // Smooth exponential camera preset transitions
      if (cameraAnimatingRef.current) {
        const activePreset = CAMERA_PRESETS[presetRef.current];
        if (presetRef.current === 'avatar' && selfRig) {
          _camGoal.set(
            selfRig.root.position.x,
            3.1,
            selfRig.root.position.z + 3.6,
          );
          _targetGoal.set(selfRig.root.position.x, 1.2, selfRig.root.position.z);
        } else {
          _camGoal.set(...activePreset.pos);
          _targetGoal.set(...activePreset.target);
        }

        camera.position.x = THREE.MathUtils.damp(camera.position.x, _camGoal.x, 5.5, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _camGoal.y, 5.5, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _camGoal.z, 5.5, dt);
        controls.target.x = THREE.MathUtils.damp(controls.target.x, _targetGoal.x, 5.5, dt);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, _targetGoal.y, 5.5, dt);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, _targetGoal.z, 5.5, dt);

        if (
          presetRef.current !== 'avatar' &&
          camera.position.distanceTo(_camGoal) < 0.04 &&
          controls.target.distanceTo(_targetGoal) < 0.04
        ) {
          cameraAnimatingRef.current = false;
        }
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    if (isSoftwareGl) {
      tick();
    } else {
      frameId = requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      renderer.domElement.removeEventListener('dblclick', onCanvasClick);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      controls.dispose();
      envRT.dispose();
      floorTex.dispose();
      contactShadowTex.dispose();
      boardTexture.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      data-testid="spatial-3d-viewport"
      data-state={webglUnavailable ? 'fallback' : 'active'}
      className="relative w-full h-[calc(100vh-210px)] min-h-[520px] overflow-hidden border border-cyan-500/30 bg-[#050A0E]"
    >
      {/* Dedicated empty mount div for WebGL canvas */}
      <div ref={mountRef} className="w-full h-full" />

      {webglUnavailable && (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[#050A0E]">
          <Box className="w-10 h-10 text-cyan-300 mb-3" />
          <h2 className="hud-heading text-base font-bold text-cyan-50">
            3D Spatial Viewfinder Unavailable
          </h2>
          <p className="mt-1 text-sm text-cyan-200/75 max-w-md">
            WebGL rendering is suspended in this browser context. Return to the 2D Blackboard to continue sketching and dispatching agent commands.
          </p>
          <button
            type="button"
            onClick={onReturnToBoard}
            className="mt-4 px-4 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300"
          >
            Return to Blackboard
          </button>
        </div>
      )}

      {/* Minimal Top-Left Spec Label (Zero Side-Panel Clutter, No backdrop-blur over WebGL) */}
      <div className="pointer-events-none absolute top-4 left-4 z-10 px-3.5 py-2 bg-[#050E16]/92 border border-cyan-400/35">
        <div className="hud-heading text-xs font-bold text-cyan-100">
          Spatial Studio · {avatars.length} Active Avatars
        </div>
        <div className="font-mono text-[11px] text-cyan-300/75 mt-0.5">
          {activeCadCard
            ? `CAD Loaded: ${activeCadCard.title} (${activeCadCard.dimensionsMm.x}×${activeCadCard.dimensionsMm.y}×${activeCadCard.dimensionsMm.z}mm)`
            : 'Drag to orbit · Scroll / pinch to scale · WASD or double-click floor to walk'}
        </div>
      </div>

      {/* Unified Collapsible Bottom Control Dock (Zero Viewport Occlusion) */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center max-w-[94vw]">
        <button
          type="button"
          onClick={() => setDockCollapsed((v) => !v)}
          aria-expanded={!dockCollapsed}
          aria-label={dockCollapsed ? 'Show 3D spatial controls' : 'Hide 3D spatial controls'}
          className="inline-flex items-center gap-1.5 px-3 py-1 bg-[#050E16]/95 border border-b-0 border-cyan-400/35 text-[11px] font-mono text-cyan-200 hover:text-cyan-50 transition-colors whitespace-nowrap"
        >
          {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          {dockCollapsed ? 'Show Controls (H)' : 'Hide Controls (H)'}
        </button>

        {!dockCollapsed && (
          <div className="flex flex-wrap md:flex-nowrap items-center justify-center gap-2 px-3 py-2 bg-[#050E16]/95 border border-cyan-400/35 shadow-xl">
            <div className="flex items-center gap-1" role="group" aria-label="Camera presets">
              {(
                [
                  { id: 'overview', icon: <Compass className="w-3.5 h-3.5" /> },
                  { id: 'blackboard', icon: <Eye className="w-3.5 h-3.5" /> },
                  { id: 'cad', icon: <Box className="w-3.5 h-3.5" /> },
                  { id: 'avatar', icon: <User className="w-3.5 h-3.5" /> },
                ] as const
              ).map((item) => {
                const active = preset === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectPreset(item.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-cyan-400 text-[#050A0E] font-semibold'
                        : 'text-cyan-200/80 hover:text-cyan-50 hover:bg-cyan-500/15'
                    }`}
                  >
                    {item.icon}
                    {CAMERA_PRESETS[item.id].label}
                  </button>
                );
              })}
            </div>

            <div className="hidden lg:block h-4 w-px bg-cyan-500/25" aria-hidden="true" />

            <div className="hidden lg:flex items-center gap-1.5 font-mono text-xs text-cyan-300/75 px-1 whitespace-nowrap">
              <Move className="w-3.5 h-3.5 text-cyan-400" />
              <span>WASD / Pinch-Zoom</span>
            </div>

            <button
              type="button"
              onClick={onReturnToBoard}
              className="px-2.5 py-1.5 text-xs font-medium border border-cyan-500/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20 transition-colors whitespace-nowrap shrink-0"
            >
              Edit 2D Board
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
