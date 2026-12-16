import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  NEUTRAL,
  armAngleRad,
  sleeveBand,
  zoneBandsFor,
  zoneColorAt,
  type Band,
  type BodyParams,
  type LoftMesh,
} from './bodyGeometry';
import { buildBodyModel, profileLoft, type BodyModel } from './bodyModel';
import { PART, fitSkin, parseSkin, registerSkin, skinFor, smoothNormals, type Skin, type SkinSex } from './skin';
import { buildShellEdges, buildShellHalf, buildSleeve, topFrame, type GarmentSpec, type ShellMesh, type TopFrame, type TubeMesh } from './garment';
import { bakeSleeveTexture, bakeTexture, type GarmentPhoto } from './garmentImage';
import { startMorphFigure, type MorphFigure } from './morphFigure';
import type { DressedBody, DressedGarment } from './morphScene';

export type ZoneVerdicts = Partial<Record<string, 'tight' | 'fit' | 'loose'>>;
export type { DressedBody };

/** What to dress the mannequin in: the garment's shape (from the size chart) and its front and back photos. */
export interface GarmentInput {
  spec: GarmentSpec;
  front: GarmentPhoto;
  back: GarmentPhoto;
}

const CM = 0.01; // scene units are metres; geometry is built in cm

/**
 * A loft's mesh, with its normals taken from the wall alone. The two end caps share their vertices with the first and
 * last ring, so counting them in would tilt the normals of those rings (towards down at the bottom of a torso, say) and
 * show as a dark or bright line wherever one part's end meets the next one's surface: round the hip, at the shoulder.
 * Rings above `visibleTopY` (the part of a leg that sinks into the pelvis) are left out too, for the same reason: they
 * slope inwards, and would tilt the normals of the last ring that shows.
 */
function toGeometry(mesh: LoftMesh, colors?: Float32Array, visibleTopY = Infinity): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  if (colors) g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const n = mesh.radial;
  const rings = (mesh.positions.length / 3 - 2) / n;
  let seen = rings - 1; // the last ring whose normals come from the wall
  while (seen > 0 && mesh.ys[seen * n]! > visibleTopY + 1e-4) seen--;
  const wallIndices = seen * n * 6; // the quads between the rings come first, the caps after them
  g.setIndex(new THREE.BufferAttribute(mesh.indices.subarray(0, wallIndices), 1));
  g.computeVertexNormals();
  const normal = g.getAttribute('normal') as THREE.BufferAttribute;
  // the rings above it (hidden) take its normals; the cap's two centres lie on no wall face: down and up
  for (let i = seen + 1; i < rings; i++) {
    for (let k = 0; k < n; k++) normal.setXYZ(i * n + k, normal.getX(seen * n + k), normal.getY(seen * n + k), normal.getZ(seen * n + k));
  }
  normal.setXYZ(rings * n, 0, -1, 0);
  normal.setXYZ(rings * n + 1, 0, 1, 0);
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  return g;
}

/**
 * Fetch the Blender-made skins (public/models/*.glb). A skin that cannot be had is not an error: the mannequin is then
 * built from the separate lofts, as before.
 */
export async function loadSkins(baseUrl: string = import.meta.env.BASE_URL): Promise<void> {
  await Promise.all(
    (['female', 'male'] as const satisfies readonly SkinSex[]).map(async (sex) => {
      try {
        const response = await fetch(`${baseUrl}models/${sex}.glb`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        registerSkin(sex, parseSkin(await response.arrayBuffer(), sex));
      } catch (error) {
        console.warn(`The ${sex} skin could not be loaded; the mannequin is built from its parts instead.`, error);
      }
    }),
  );
}

/** The skin's mesh for a posed body: one welded surface, its normals taken across every joint. */
function skinGeometry(skin: Skin, positions: Float32Array, colors: Float32Array): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.setIndex(new THREE.BufferAttribute(skin.indices.slice(), 1));
  g.computeVertexNormals();
  smoothNormals(skin, (g.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array);
  return g;
}

/** Zone colours for the skin: arms by the sleeve (height below the shoulder pivot), the rest by height, the head plain. */
function skinColors(skin: Skin, heights: Float32Array, p: BodyParams, verdicts: ZoneVerdicts): Float32Array {
  const bands = zoneBandsFor(p);
  const body = [...bands.torso, ...bands.leg];
  const sleeve = [sleeveBand(p)];
  const out = new Float32Array(skin.count * 3);
  for (let v = 0; v < skin.count; v++) {
    const part = skin.part[v]!;
    const [r, g, b] =
      part === PART.head
        ? NEUTRAL
        : zoneColorAt(heights[v]!, p.heightCm, part === PART.armL || part === PART.armR ? sleeve : body, verdicts);
    out[v * 3] = r;
    out[v * 3 + 1] = g;
    out[v * 3 + 2] = b;
  }
  return out;
}

function colorsFor(mesh: LoftMesh, heightCm: number, bands: readonly Band[], verdicts: ZoneVerdicts): Float32Array {
  const out = new Float32Array(mesh.ys.length * 3);
  for (let i = 0; i < mesh.ys.length; i++) {
    const [r, g, b] = zoneColorAt(mesh.ys[i]!, heightCm, bands, verdicts);
    out[i * 3] = r;
    out[i * 3 + 1] = g;
    out[i * 3 + 2] = b;
  }
  return out;
}

/** Cloth: rough, with a soft sheen where it turns away from the light; its inside is darker than its outside. */
function clothMaterial(params: THREE.MeshPhysicalMaterialParameters): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    roughness: 0.92,
    metalness: 0,
    sheen: 0.6,
    sheenRoughness: 0.6,
    sheenColor: new THREE.Color(0x9a9a9a),
    side: THREE.DoubleSide,
    ...params,
  });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      'gl_FragColor.rgb *= gl_FrontFacing ? 1.0 : 0.62;\n#include <dithering_fragment>',
    );
  };
  material.customProgramCacheKey = () => 'cloth-darker-inside';
  return material;
}

function shellGeometry(mesh: ShellMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  g.computeVertexNormals();
  return g;
}

function tubeGeometry(mesh: TubeMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  g.computeVertexNormals();
  return g;
}

/**
 * Placeholder lofted mannequin. Rebuilds its geometry whenever the body parameters change (a few thousand
 * vertices: cheap) and recolours zones from fit verdicts.
 */
export class Mannequin {
  readonly group = new THREE.Group();
  private readonly parts = new THREE.Group();
  // a matte, slightly soft finish: it shows the shape without competing with the garment
  private readonly plain = new THREE.MeshStandardMaterial({
    color: new THREE.Color(NEUTRAL[0], NEUTRAL[1], NEUTRAL[2]),
    roughness: 0.82,
    metalness: 0,
  });
  private readonly zoned = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.82,
    metalness: 0,
  });
  private params: BodyParams | null = null;
  private verdicts: ZoneVerdicts = {};
  private garment: GarmentInput | null = null;
  /** Baked panel textures, kept while the photo and the garment's size are unchanged (sliders change neither). */
  private textures = new Map<string, THREE.CanvasTexture>();
  private garmentMaterials: THREE.Material[] = [];
  /** The blend-shape body (morphFigure.ts), once it has loaded; until then (or without it) the ring mannequin. */
  private morph: MorphFigure | null = null;
  // satin, like a good display mannequin: a soft sheen that shows the shape's curvature
  private readonly morphMaterial = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    color: new THREE.Color(0.9, 0.9, 0.9),
    roughness: 0.5,
    metalness: 0,
    clearcoat: 0.3,
    clearcoatRoughness: 0.42,
  });
  private morphGarment: { key: string; front: THREE.Material; back: THREE.Material; sleeves: THREE.Material } | null = null;
  /** Called when something changed and the scene should be drawn again (the stage sets it). */
  onChange: () => void = () => {};
  /** Called with every solved body (the sliders read their part girths back from it). */
  onDressed: (body: DressedBody) => void = () => {};

  constructor() {
    this.group.scale.setScalar(CM);
    this.group.add(this.parts);
  }

  /**
   * Load the blend-shape body and switch to it. Resolves false (and keeps the ring mannequin) if it cannot be had:
   * the files are missing, or the browser has no module workers.
   */
  async startMorph(): Promise<boolean> {
    try {
      const figure = await startMorphFigure({
        bodyMaterial: this.morphMaterial,
        garmentMaterials: (texture) => this.morphGarmentMaterials(texture),
        onDressed: (body) => this.onDressed(body),
        onChange: () => this.onChange(),
      });
      this.morph = figure;
      this.clear();
      this.group.add(figure.group);
      figure.setVerdicts(this.verdicts);
      if (this.params) figure.request(this.params, this.garment?.spec ?? null);
      return true;
    } catch (error) {
      console.warn('The blend-shape body could not be loaded; the mannequin is built from its parts instead.', error);
      return false;
    }
  }

  /** Whether the blend-shape body is the one on show. */
  get usesMorph(): boolean {
    return this.morph !== null;
  }

  /** Advance the body's easing to `now` (ms). Returns whether it is still moving. */
  tick(now: number): boolean {
    return this.morph?.tick(now) ?? false;
  }

  update(params: BodyParams): void {
    this.params = params;
    if (this.morph) this.morph.request(params, this.garment?.spec ?? null);
    else this.rebuild();
  }

  setVerdicts(verdicts: ZoneVerdicts): void {
    this.verdicts = verdicts;
    if (this.morph) this.morph.setVerdicts(verdicts);
    else if (this.params) this.rebuild();
  }

  /** Dress the mannequin (null: undress it). Only tops are supported for now. */
  setGarment(garment: GarmentInput | null): void {
    this.garment = garment;
    if (this.morph) {
      this.morphGarment = null; // new photos: new materials
      if (this.params) this.morph.request(this.params, garment?.spec ?? null);
    } else if (this.params) this.rebuild();
  }

  /** The panel materials for the blend-shape body's garment, baked for its size (kept while that is unchanged). */
  private morphGarmentMaterials(texture: DressedGarment['texture']): { front: THREE.Material; back: THREE.Material; sleeves: THREE.Material } | null {
    const g = this.garment;
    if (!g) return null;
    const key = [g.front.id, g.back.id, texture.texWidthCm.toFixed(2), texture.lengthCm.toFixed(2), texture.hemFlatWidthCm.toFixed(2)].join('|');
    if (this.morphGarment?.key === key) return this.morphGarment;
    const used = new Set<string>();
    const front = clothMaterial({ map: this.panelTexture(g.front, texture, used) });
    const back = clothMaterial({ map: this.panelTexture(g.back, texture, used) });
    const sleeves = clothMaterial({ map: this.sleeveTexture(g.front, g.back, used) });
    for (const [k, t] of this.textures) {
      if (!used.has(k)) {
        t.dispose();
        this.textures.delete(k);
      }
    }
    const old = this.morphGarment;
    this.morphGarment = { key, front, back, sleeves };
    // the meshes take the new materials as the figure applies them; the old ones go a frame later
    if (old) requestAnimationFrame(() => [old.front, old.back, old.sleeves].forEach((m) => m.dispose()));
    return this.morphGarment;
  }

  dispose(): void {
    this.clear();
    this.morph?.dispose();
    this.morphMaterial.dispose();
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    this.plain.dispose();
    this.zoned.dispose();
  }

  private clear(): void {
    this.parts.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry !== undefined) o.geometry.dispose();
    });
    this.parts.clear();
    for (const m of this.garmentMaterials) m.dispose();
    this.garmentMaterials = [];
  }

  /** Both sleeves' texture, read from the photos' sleeves (the same for every size). */
  private sleeveTexture(front: GarmentPhoto, back: GarmentPhoto, used: Set<string>): THREE.CanvasTexture {
    const key = ['sleeves', front.id, back.id].join('|');
    used.add(key);
    let texture = this.textures.get(key);
    if (!texture) {
      texture = new THREE.CanvasTexture(bakeSleeveTexture(front, back));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      this.textures.set(key, texture);
    }
    return texture;
  }

  private panelTexture(photo: GarmentPhoto, frame: Pick<TopFrame, 'texWidthCm' | 'lengthCm' | 'hemFlatWidthCm'>, used: Set<string>): THREE.CanvasTexture {
    const key = [photo.id, frame.texWidthCm.toFixed(2), frame.lengthCm.toFixed(2), frame.hemFlatWidthCm.toFixed(2)].join('|');
    used.add(key);
    let texture = this.textures.get(key);
    if (!texture) {
      texture = new THREE.CanvasTexture(bakeTexture(photo, frame));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      this.textures.set(key, texture);
    }
    return texture;
  }

  /** The garment's shell and its sleeves. The shell's panels are wrapped with the photos, the sleeves are plain. */
  private addGarment(p: BodyParams, g: GarmentInput, arms: THREE.Group[], model: BodyModel): void {
    const frame = topFrame(p, g.spec, model);
    const used = new Set<string>();
    const panels: Array<[ShellMesh, ShellMesh, GarmentPhoto]> = [
      [buildShellHalf(frame, 'front'), buildShellEdges(frame, 'front'), g.front],
      [buildShellHalf(frame, 'back'), buildShellEdges(frame, 'back'), g.back],
    ];
    for (const [mesh, edges, photo] of panels) {
      const material = clothMaterial({ map: this.panelTexture(photo, frame, used) });
      this.garmentMaterials.push(material);
      this.parts.add(new THREE.Mesh(shellGeometry(mesh), material));
      this.parts.add(new THREE.Mesh(shellGeometry(edges), material)); // the hem's and the neckline's thickness
    }
    for (const [key, texture] of this.textures) {
      if (!used.has(key)) {
        texture.dispose();
        this.textures.delete(key);
      }
    }

    const sleeveMaterial = clothMaterial({
      color: new THREE.Color().setRGB(g.front.color[0], g.front.color[1], g.front.color[2], THREE.SRGBColorSpace),
    });
    this.garmentMaterials.push(sleeveMaterial);
    const sleeveGeometry = tubeGeometry(buildSleeve(p, g.spec, model));
    for (const arm of arms) {
      // arms share nothing but the geometry, which `clear` disposes through the first mesh that uses it
      arm.add(new THREE.Mesh(sleeveGeometry, sleeveMaterial));
    }
  }

  private rebuild(): void {
    const p = this.params!;
    this.clear();

    const H = p.heightCm;
    const bands = zoneBandsFor(p); // follow the body when leg / back length stretch it
    const model = buildBodyModel(p);
    const angle = armAngleRad(p);
    const skin = skinFor(p.sex);

    if (skin) {
      // one welded surface, made in Blender, that follows the rings (see skin.ts)
      const heights = new Float32Array(skin.count);
      const positions = fitSkin(skin, model, angle, heights);
      this.parts.add(new THREE.Mesh(skinGeometry(skin, positions, skinColors(skin, heights, p, this.verdicts)), this.zoned));
    } else {
      // torso, neck included (coloured by chest / waist / hip / shoulder)
      const torso = profileLoft(model.torso);
      this.parts.add(new THREE.Mesh(toGeometry(torso, colorsFor(torso, H, bands.torso, this.verdicts)), this.zoned));

      // legs, feet included (coloured by thigh)
      for (const rings of [model.legL, model.legR]) {
        const legMesh = profileLoft(rings);
        this.parts.add(new THREE.Mesh(toGeometry(legMesh, colorsFor(legMesh, H, bands.leg, this.verdicts), model.legSeamY), this.zoned));
      }

      // head
      this.parts.add(new THREE.Mesh(toGeometry(profileLoft(model.head.rings)), this.plain));
    }

    // arms swing out from the shoulder pivot; the garment's sleeves hang from these (without a skin they carry the arm too)
    const arms: THREE.Group[] = [];
    for (const [rings, side] of [
      [model.armL, 1],
      [model.armR, -1],
    ] as const) {
      const arm = new THREE.Group();
      arm.position.set(side * model.pivot.x, model.pivot.y, model.pivot.z);
      arm.rotation.z = side * angle;
      if (!skin) {
        const armMesh = profileLoft(rings);
        arm.add(new THREE.Mesh(toGeometry(armMesh, colorsFor(armMesh, H, [sleeveBand(p)], this.verdicts)), this.zoned));
      }
      this.parts.add(arm);
      arms.push(arm);
    }

    if (this.garment) this.addGarment(p, this.garment, arms, model);
  }
}

export interface StageOptions {
  container: HTMLElement;
}

/** Renderer, camera, lights and orbit controls around a Mannequin. Renders on demand (no idle loop). */
export class Stage {
  readonly mannequin = new Mannequin();
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
  private readonly controls: OrbitControls;
  private readonly container: HTMLElement;
  private frameRequested = false;
  private framedHeight = 0;

  constructor({ container }: StageOptions) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    // a film-like response that keeps the garment photo's colours (no hue shift) and rolls the highlights off softly
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.setAttribute('aria-label', '3D mannequin');

    // a soft studio environment: it is what the glossy mannequin reflects (and it lights the garment a little)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.32;
    pmrem.dispose();

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8f8a82, 0.25));
    // a key light from the front left, high enough to model the form (the bust, the waist's curve, the knees)
    const key = new THREE.DirectionalLight(0xffffff, 2.3);
    key.position.set(2.4, 3, 2.2);
    this.scene.add(key);
    // a soft light from straight above casts the contact shadow that grounds the figure
    const top = new THREE.DirectionalLight(0xffffff, 0.3);
    top.position.set(0.4, 6, 0.8);
    top.castShadow = true;
    top.shadow.mapSize.set(1024, 1024);
    top.shadow.camera.left = -0.8;
    top.shadow.camera.right = 0.8;
    top.shadow.camera.top = 0.8;
    top.shadow.camera.bottom = -0.8;
    top.shadow.camera.near = 2;
    top.shadow.camera.far = 8;
    top.shadow.bias = -0.0005;
    top.shadow.normalBias = 0.02;
    top.shadow.radius = 8;
    this.scene.add(top);
    const rim = new THREE.DirectionalLight(0xffffff, 1.1);
    rim.position.set(-2.5, 2.2, -2.5);
    this.scene.add(rim);

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(0.75, 64),
      new THREE.MeshBasicMaterial({ color: 0xdcd8d0, transparent: true, opacity: 0.7 }),
    );
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);
    const shadowCatcher = new THREE.Mesh(new THREE.CircleGeometry(1.2, 64), new THREE.ShadowMaterial({ opacity: 0.3 }));
    shadowCatcher.rotation.x = -Math.PI / 2;
    shadowCatcher.position.y = 0.001;
    shadowCatcher.receiveShadow = true;
    this.scene.add(shadowCatcher);
    this.mannequin.onChange = () => this.requestRender();

    this.scene.add(this.mannequin.group);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enablePan = false;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 7;
    this.controls.maxPolarAngle = Math.PI * 0.55;
    this.controls.addEventListener('change', () => this.requestRender());

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  /** Re-aim the camera for a new body height, keeping whatever orbit angle the user chose. */
  frame(heightCm: number): void {
    const h = heightCm * CM;
    const target = new THREE.Vector3(0, h * 0.5, 0);
    if (this.framedHeight === 0) {
      this.camera.position.set(0, h * 0.62, h * 1.9 + 0.5);
    } else {
      const dir = this.camera.position.clone().sub(this.controls.target);
      dir.multiplyScalar(heightCm / this.framedHeight);
      this.camera.position.copy(target).add(dir);
    }
    this.controls.target.copy(target);
    this.controls.update();
    this.framedHeight = heightCm;
    this.requestRender();
  }

  /**
   * Put the camera on a given side of the figure, aimed at a given height (a fraction of the framed height).
   * azimuth: 0 = in front, 90 = the figure's left side, 180 = behind. distance: metres from the aim point.
   */
  setView(azimuthDeg: number, options: { aim?: number; distance?: number; elevationDeg?: number } = {}): void {
    const h = this.framedHeight * CM;
    const aim = (options.aim ?? 0.5) * h;
    const distance = options.distance ?? h * 1.9 + 0.5;
    const az = (azimuthDeg * Math.PI) / 180;
    const el = ((options.elevationDeg ?? 8) * Math.PI) / 180;
    this.controls.target.set(0, aim, 0);
    this.camera.position.set(
      distance * Math.cos(el) * Math.sin(az),
      aim + distance * Math.sin(el),
      distance * Math.cos(el) * Math.cos(az),
    );
    this.controls.update();
    this.requestRender();
  }

  /**
   * Zoom out if a figure of this height would no longer fit the frame. Never zooms in: that would make every
   * slider drag change the zoom, and `frame()` already resets the view when the height itself changes.
   */
  ensureFits(heightCm: number): void {
    if (heightCm > this.framedHeight + 0.5) this.frame(heightCm);
  }

  requestRender(): void {
    if (this.frameRequested) return;
    this.frameRequested = true;
    requestAnimationFrame((now) => {
      this.frameRequested = false;
      // while the body eases towards a new shape, keep drawing; once it rests, draw only on demand again
      const moving = this.mannequin.tick(now);
      this.renderer.render(this.scene, this.camera);
      if (moving) this.requestRender();
    });
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }
}
