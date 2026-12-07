import * as THREE from 'three';
import type { AvatarUser, GenerativeCadCard } from '../types/blackboard';

/**
 * Generates a subtle radial contact shadow CanvasTexture for grounded 3D figure-ground separation.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.28)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates a tileable architectural studio floor grid & micro-texture.
 */
export function createStudioFloorTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#131A26';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle tile panel variation
  ctx.fillStyle = '#161E2C';
  ctx.fillRect(4, 4, 248, 248);
  ctx.fillRect(260, 260, 248, 248);

  // Fine architectural grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, 512, 512);
  ctx.beginPath();
  ctx.moveTo(256, 0);
  ctx.lineTo(256, 512);
  ctx.moveTo(0, 256);
  ctx.lineTo(512, 256);
  ctx.stroke();

  // Registration crosses
  ctx.strokeStyle = 'rgba(96, 165, 250, 0.25)';
  ctx.lineWidth = 2;
  const pts = [
    [0, 0],
    [256, 256],
  ];
  for (const [x, y] of pts) {
    ctx.beginPath();
    ctx.moveTo(x - 10, y);
    ctx.lineTo(x + 10, y);
    ctx.moveTo(x, y - 10);
    ctx.lineTo(x, y + 10);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(12, 12);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Creates a crisp floating nameplate Sprite above a 3D avatar.
 */
export function createNameplateSprite(name: string, role: string, accentHex: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 360;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, 360, 96);

  // Rounded dark backing
  ctx.fillStyle = 'rgba(11, 15, 23, 0.88)';
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(12, 12, 336, 72, 14);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#F8FAFC';
  ctx.font = '600 24px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(name, 180, 44);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 17px "DM Sans", sans-serif';
  ctx.fillText(role, 180, 70);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.65, 0.44, 1);
  return sprite;
}

export interface AvatarRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  leftArm: THREE.Object3D;
  rightArm: THREE.Object3D;
  ringMesh?: THREE.Object3D;
  outerGimbal?: THREE.Object3D;
  innerGimbal?: THREE.Object3D;
  isJarvis: boolean;
}

/**
 * Builds a composite 10-part game-style 3D collaborator avatar (bottom-center grounded at y = 0).
 */
export function buildGameAvatar(
  user: AvatarUser,
  contactShadowTex: THREE.CanvasTexture,
): AvatarRig {
  const root = new THREE.Group();
  root.name = `avatar-${user.id}`;
  root.position.set(user.x, 0, user.z);
  root.rotation.y = user.rotationY;

  // Ground contact shadow
  const shadowMesh = new THREE.Mesh(
    new THREE.CircleGeometry(0.68, 24),
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    }),
  );
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.y = 0.015;
  root.add(shadowMesh);

  // Presence ring on floor
  const floorRing = new THREE.Mesh(
    new THREE.RingGeometry(0.48, 0.56, 32),
    new THREE.MeshStandardMaterial({
      color: user.color,
      emissive: user.color,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.4,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );
  floorRing.rotation.x = -Math.PI / 2;
  floorRing.position.y = 0.025;
  root.add(floorRing);

  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  if (user.isJarvis) {
    // Composite multi-part Jarvis Core Sentinel (gyroscopic AI orb)
    const titaniumMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      metalness: 0.88,
      roughness: 0.22,
    });
    const darkAlloyMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      metalness: 0.72,
      roughness: 0.45,
    });
    const coreGlowMat = new THREE.MeshStandardMaterial({
      color: 0x60a5fa,
      emissive: 0x3b82f6,
      emissiveIntensity: 1.25,
      roughness: 0.15,
      metalness: 0.3,
    });

    const coreAssembly = new THREE.Group();
    coreAssembly.position.y = 1.45;
    bodyGroup.add(coreAssembly);

    // Inner faceted AI core
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 1), coreGlowMat);
    core.castShadow = true;
    coreAssembly.add(core);

    // Equatorial machined collar
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 24), darkAlloyMat);
    collar.castShadow = true;
    coreAssembly.add(collar);

    // Outer gimbal ring
    const outerGimbal = new THREE.Group();
    const ring1 = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.032, 12, 36), titaniumMat);
    ring1.castShadow = true;
    outerGimbal.add(ring1);
    for (let i = 0; i < 4; i += 1) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 0.04), darkAlloyMat);
      const a = (i / 4) * Math.PI * 2;
      fin.position.set(Math.cos(a) * 0.46, Math.sin(a) * 0.46, 0);
      fin.rotation.z = a;
      outerGimbal.add(fin);
    }
    coreAssembly.add(outerGimbal);

    // Inner gimbal ring
    const innerGimbal = new THREE.Group();
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.024, 12, 32), titaniumMat);
    ring2.rotation.x = Math.PI / 2;
    innerGimbal.add(ring2);
    coreAssembly.add(innerGimbal);

    // Lower emitter cone
    const emitter = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.22, 16), darkAlloyMat);
    emitter.position.y = -0.36;
    emitter.rotation.x = Math.PI;
    coreAssembly.add(emitter);

    const nameplate = createNameplateSprite(user.name, user.role, user.color);
    nameplate.position.set(0, 2.35, 0);
    root.add(nameplate);

    return {
      root,
      bodyGroup: coreAssembly,
      leftArm: outerGimbal,
      rightArm: innerGimbal,
      ringMesh: floorRing,
      outerGimbal,
      innerGimbal,
      isJarvis: true,
    };
  }

  // Materials with clear roughness/metalness contrast
  const suitMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.72,
    metalness: 0.18,
  });
  const armorMat = new THREE.MeshStandardMaterial({
    color: user.color,
    roughness: 0.34,
    metalness: 0.45,
  });
  const metalTrimMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.22,
    metalness: 0.85,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: user.visorColor,
    emissive: user.color,
    emissiveIntensity: 0.7,
    roughness: 0.12,
    metalness: 0.88,
  });

  // 1. Boots & legs (grounded at y = 0)
  const bootGeo = new THREE.BoxGeometry(0.16, 0.12, 0.24);
  const legGeo = new THREE.CylinderGeometry(0.075, 0.068, 0.56, 12);

  for (const side of [-1, 1]) {
    const boot = new THREE.Mesh(bootGeo, suitMat);
    boot.position.set(side * 0.14, 0.06, 0.03);
    boot.castShadow = true;
    bodyGroup.add(boot);

    const leg = new THREE.Mesh(legGeo, suitMat);
    leg.position.set(side * 0.14, 0.38, 0);
    leg.castShadow = true;
    bodyGroup.add(leg);

    const kneePad = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.11, 0.06), armorMat);
    kneePad.position.set(side * 0.14, 0.4, 0.07);
    bodyGroup.add(kneePad);
  }

  // 2. Pelvis & Sculpted Torso Armor
  const pelvis = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.18, 0.16, 14), suitMat);
  pelvis.position.y = 0.72;
  pelvis.castShadow = true;
  bodyGroup.add(pelvis);

  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.2, 0.52, 16), armorMat);
  torso.position.y = 1.04;
  torso.castShadow = true;
  bodyGroup.add(torso);

  const chestBadge = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.08), metalTrimMat);
  chestBadge.position.set(0, 1.12, 0.2);
  bodyGroup.add(chestBadge);

  // Back comms pack
  const backpack = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.36, 0.16), suitMat);
  backpack.position.set(0, 1.08, -0.22);
  backpack.castShadow = true;
  bodyGroup.add(backpack);

  // 3. Articulated Shoulder Pauldrons & Arms
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.33, 1.24, 0);
  const leftPauldron = new THREE.Mesh(new THREE.SphereGeometry(0.12, 14, 10), armorMat);
  leftArm.add(leftPauldron);
  const leftLimb = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.055, 0.48, 10), suitMat);
  leftLimb.position.y = -0.25;
  leftLimb.castShadow = true;
  leftArm.add(leftLimb);
  bodyGroup.add(leftArm);

  const rightArm = new THREE.Group();
  rightArm.position.set(0.33, 1.24, 0);
  const rightPauldron = new THREE.Mesh(new THREE.SphereGeometry(0.12, 14, 10), armorMat);
  rightArm.add(rightPauldron);
  const rightLimb = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.055, 0.48, 10), suitMat);
  rightLimb.position.y = -0.25;
  rightLimb.castShadow = true;
  rightArm.add(rightLimb);

  // Stylus / tablet prop held in right hand
  const stylus = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.01, 0.28, 8), visorMat);
  stylus.position.set(0, -0.46, 0.12);
  stylus.rotation.x = Math.PI / 2.6;
  rightArm.add(stylus);
  rightArm.rotation.x = -0.42;
  bodyGroup.add(rightArm);

  // 4. Helmeted Game-Style Head + Visor + Antenna
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 0.12, 12), suitMat);
  neck.position.y = 1.34;
  bodyGroup.add(neck);

  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.22, 18, 14), metalTrimMat);
  helmet.position.y = 1.54;
  helmet.scale.set(1.0, 0.96, 1.06);
  helmet.castShadow = true;
  bodyGroup.add(helmet);

  const visor = new THREE.Mesh(
    new THREE.CylinderGeometry(0.215, 0.215, 0.11, 18, 1, false, -Math.PI * 0.35, Math.PI * 0.7),
    visorMat,
  );
  visor.position.set(0, 1.54, 0.03);
  bodyGroup.add(visor);

  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.015, 0.22, 8), armorMat);
  antenna.position.set(0.21, 1.66, -0.02);
  antenna.rotation.z = -0.18;
  bodyGroup.add(antenna);

  // Nameplate sprite
  const nameplate = createNameplateSprite(user.name, user.role, user.color);
  nameplate.position.set(0, 2.18, 0);
  root.add(nameplate);

  return {
    root,
    bodyGroup,
    leftArm,
    rightArm,
    ringMesh: floorRing,
    isJarvis: false,
  };
}

/**
 * Builds the 3D Architectural Blackboard Easel in the center-back of the studio.
 */
export function buildBlackboardEasel(boardTexture: THREE.Texture): THREE.Group {
  const group = new THREE.Group();
  group.position.set(0, 0, -4.2);

  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.75,
    roughness: 0.3,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    metalness: 0.85,
    roughness: 0.2,
  });

  // Left and right steel base stanchions (grounded at y = 0)
  for (const side of [-2.45, 2.45]) {
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, 1.2), frameMat);
    foot.position.set(side, 0.04, 0);
    foot.castShadow = true;
    foot.receiveShadow = true;
    group.add(foot);

    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.1, 3.25, 0.12), frameMat);
    pillar.position.set(side, 1.66, 0);
    pillar.castShadow = true;
    group.add(pillar);
  }

  // Backing board housing
  const housing = new THREE.Mesh(new THREE.BoxGeometry(4.95, 3.12, 0.12), frameMat);
  housing.position.set(0, 2.05, -0.02);
  housing.castShadow = true;
  housing.receiveShadow = true;
  group.add(housing);

  // Live mirrored Blackboard CanvasTexture plane
  const screenMat = new THREE.MeshStandardMaterial({
    map: boardTexture,
    color: 0xffffff,
    roughness: 0.55,
    metalness: 0.08,
    emissive: 0x111827,
    emissiveIntensity: 0.25,
  });
  const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(4.74, 2.94), screenMat);
  screenMesh.position.set(0, 2.05, 0.055);
  group.add(screenMesh);

  // Bottom chalk tray
  const tray = new THREE.Mesh(new THREE.BoxGeometry(4.95, 0.07, 0.24), trimMat);
  tray.position.set(0, 0.48, 0.1);
  group.add(tray);

  // Overhead studio luminaire bar
  const lampBar = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.07, 0.14), trimMat);
  lampBar.position.set(0, 3.74, 0.35);
  group.add(lampBar);

  return group;
}

/**
 * Builds a composite 3D CAD Hardware Model on a holographic inspection pedestal.
 */
export function buildCadPedestalAndModel(
  cadCard: GenerativeCadCard | null,
  contactShadowTex: THREE.CanvasTexture,
): { group: THREE.Group; modelPivot: THREE.Group } {
  const group = new THREE.Group();
  group.position.set(3.4, 0, -1.6);

  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.65,
    roughness: 0.38,
  });
  const ringMat = new THREE.MeshStandardMaterial({
    color: 0x3b82f6,
    emissive: 0x2563eb,
    emissiveIntensity: 0.75,
    roughness: 0.25,
    metalness: 0.5,
  });

  // Ground shadow
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(1.15, 28),
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.015;
  group.add(shadow);

  // Pedestal base + tapered column + top platter
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.88, 0.96, 0.18, 28), baseMat);
  plinth.position.y = 0.09;
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  group.add(plinth);

  const column = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.62, 0.72, 24), baseMat);
  column.position.y = 0.54;
  column.castShadow = true;
  group.add(column);

  const platter = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.76, 0.08, 28), baseMat);
  platter.position.y = 0.94;
  group.add(platter);

  const holoRing = new THREE.Mesh(new THREE.TorusGeometry(0.82, 0.018, 10, 42), ringMat);
  holoRing.rotation.x = Math.PI / 2;
  holoRing.position.y = 0.98;
  group.add(holoRing);

  const modelPivot = new THREE.Group();
  modelPivot.position.y = 1.48;
  group.add(modelPivot);

  const alumMat = new THREE.MeshStandardMaterial({
    color: 0xdbe4f0,
    metalness: 0.92,
    roughness: 0.2,
  });
  const anodizedMat = new THREE.MeshStandardMaterial({
    color: 0x2563eb,
    metalness: 0.78,
    roughness: 0.28,
  });
  const carbonMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.35,
    roughness: 0.65,
  });

  const shape = cadCard?.shape ?? 'actuator';

  if (shape === 'enclosure') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.44, 0.68), carbonMat);
    body.castShadow = true;
    modelPivot.add(body);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(0.99, 0.06, 0.72), alumMat);
    lid.position.y = 0.24;
    modelPivot.add(lid);
    for (let i = -3; i <= 3; i += 1) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.14, 0.64), anodizedMat);
      fin.position.set(i * 0.12, 0.32, 0);
      modelPivot.add(fin);
    }
  } else if (shape === 'drone_frame') {
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.14, 16), carbonMat);
    modelPivot.add(hub);
    for (let i = 0; i < 4; i += 1) {
      const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.05, 0.07), alumMat);
      arm.position.set(Math.cos(angle) * 0.36, 0, Math.sin(angle) * 0.36);
      arm.rotation.y = -angle;
      modelPivot.add(arm);

      const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.12, 16), anodizedMat);
      motor.position.set(Math.cos(angle) * 0.7, 0.06, Math.sin(angle) * 0.7);
      modelPivot.add(motor);
    }
  } else if (shape === 'sensor_pod') {
    const shell = new THREE.Mesh(new THREE.SphereGeometry(0.36, 22, 16), alumMat);
    shell.scale.set(1.2, 0.85, 0.9);
    modelPivot.add(shell);
    const lensRing = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.16, 24), carbonMat);
    lensRing.rotation.x = Math.PI / 2;
    lensRing.position.z = 0.3;
    modelPivot.add(lensRing);
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.04, 24), anodizedMat);
    glass.rotation.x = Math.PI / 2;
    glass.position.z = 0.38;
    modelPivot.add(glass);
  } else {
    // Detailed RA-4000-X Rotary Actuator assembly (8 distinct machined parts)
    const mainDrum = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.26, 28), alumMat);
    mainDrum.rotation.z = Math.PI / 2;
    mainDrum.castShadow = true;
    modelPivot.add(mainDrum);

    const endCap = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.08, 28), anodizedMat);
    endCap.rotation.z = Math.PI / 2;
    endCap.position.x = -0.17;
    modelPivot.add(endCap);

    const driveCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.24, 24), alumMat);
    driveCollar.rotation.z = Math.PI / 2;
    driveCollar.position.x = 0.22;
    modelPivot.add(driveCollar);

    // Output pinion shaft + gear teeth
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.44, 16), carbonMat);
    shaft.rotation.z = Math.PI / 2;
    shaft.position.x = 0.42;
    modelPivot.add(shaft);

    for (let i = 0; i < 10; i += 1) {
      const a = (i / 10) * Math.PI * 2;
      const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.045, 0.04), alumMat);
      tooth.position.set(0.4, Math.cos(a) * 0.13, Math.sin(a) * 0.13);
      tooth.rotation.x = a;
      modelPivot.add(tooth);
    }

    // Mounting flange & lower wheel link
    const flange = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.56, 0.18), alumMat);
    flange.position.set(0, -0.24, 0);
    modelPivot.add(flange);

    const lowerHub = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.28, 20), carbonMat);
    lowerHub.rotation.z = Math.PI / 2;
    lowerHub.position.set(-0.22, -0.42, 0);
    modelPivot.add(lowerHub);
  }

  return { group, modelPivot };
}
