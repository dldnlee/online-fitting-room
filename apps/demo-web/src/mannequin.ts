import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  ARM_PIVOT_INSET,
  NEUTRAL,
  armAngleRad,
  armLength,
  armSections,
  buildLoft,
  layoutY,
  legOffsetX,
  legSections,
  neckSections,
  shoulderHalfWidth,
  sleeveBand,
  torsoSections,
  zoneBandsFor,
  zoneColorAt,
  type Band,
  type BodyParams,
  type LoftMesh,
} from './bodyGeometry';
import { buildShellHalf, buildSleeve, topFrame, type GarmentSpec, type ShellMesh, type TopFrame, type TubeMesh } from './garment';
import { bakeTexture, type GarmentPhoto } from './garmentImage';

export type ZoneVerdicts = Partial<Record<string, 'tight' | 'fit' | 'loose'>>;

/** What to dress the mannequin in: the garment's shape (from the size chart) and its front and back photos. */
export interface GarmentInput {
  spec: GarmentSpec;
  front: GarmentPhoto;
  back: GarmentPhoto;
}

const CM = 0.01; // scene units are metres; geometry is built in cm

function toGeometry(mesh: LoftMesh, colors?: Float32Array): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  if (colors) g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  g.computeVertexNormals();
  return g;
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

function ellipsoid(rx: number, ry: number, rz: number, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), material);
  mesh.scale.set(rx, ry, rz);
  return mesh;
}

/**
 * Placeholder lofted mannequin. Rebuilds its geometry whenever the body parameters change (a few thousand
 * vertices: cheap) and recolours zones from fit verdicts.
 */
export class Mannequin {
  readonly group = new THREE.Group();
  private readonly parts = new THREE.Group();
  private readonly plain = new THREE.MeshStandardMaterial({
    color: new THREE.Color(NEUTRAL[0], NEUTRAL[1], NEUTRAL[2]),
    roughness: 0.75,
  });
  private readonly zoned = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
  private params: BodyParams | null = null;
  private verdicts: ZoneVerdicts = {};
  private garment: GarmentInput | null = null;
  /** Baked panel textures, kept while the photo and the garment's size are unchanged (sliders change neither). */
  private textures = new Map<string, THREE.CanvasTexture>();
  private garmentMaterials: THREE.Material[] = [];

  constructor() {
    this.group.scale.setScalar(CM);
    this.group.add(this.parts);
  }

  update(params: BodyParams): void {
    this.params = params;
    this.rebuild();
  }

  setVerdicts(verdicts: ZoneVerdicts): void {
    this.verdicts = verdicts;
    if (this.params) this.rebuild();
  }

  /** Dress the mannequin (null: undress it). Only tops are supported for now. */
  setGarment(garment: GarmentInput | null): void {
    this.garment = garment;
    if (this.params) this.rebuild();
  }

  dispose(): void {
    this.clear();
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

  private panelTexture(photo: GarmentPhoto, frame: TopFrame, used: Set<string>): THREE.CanvasTexture {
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
  private addGarment(p: BodyParams, g: GarmentInput, arms: THREE.Group[]): void {
    const frame = topFrame(p, g.spec);
    const used = new Set<string>();
    const panels: Array<[ShellMesh, GarmentPhoto]> = [
      [buildShellHalf(frame, 'front'), g.front],
      [buildShellHalf(frame, 'back'), g.back],
    ];
    for (const [mesh, photo] of panels) {
      const material = new THREE.MeshStandardMaterial({
        map: this.panelTexture(photo, frame, used),
        roughness: 0.9,
        side: THREE.DoubleSide,
      });
      this.garmentMaterials.push(material);
      this.parts.add(new THREE.Mesh(shellGeometry(mesh), material));
    }
    for (const [key, texture] of this.textures) {
      if (!used.has(key)) {
        texture.dispose();
        this.textures.delete(key);
      }
    }

    const sleeveMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color().setRGB(g.front.color[0], g.front.color[1], g.front.color[2], THREE.SRGBColorSpace),
      roughness: 0.9,
      side: THREE.DoubleSide,
    });
    this.garmentMaterials.push(sleeveMaterial);
    const sleeveGeometry = tubeGeometry(buildSleeve(p, g.spec));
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

    // torso (coloured by chest / waist / hip / shoulder)
    const torso = buildLoft(torsoSections(p));
    this.parts.add(new THREE.Mesh(toGeometry(torso, colorsFor(torso, H, bands.torso, this.verdicts)), this.zoned));

    // legs (coloured by thigh), plus feet
    const legMesh = buildLoft(legSections(p));
    const legColors = colorsFor(legMesh, H, bands.leg, this.verdicts);
    const offset = legOffsetX(p);
    for (const side of [-1, 1]) {
      const leg = new THREE.Mesh(toGeometry(legMesh, legColors), this.zoned);
      leg.position.x = side * offset;
      this.parts.add(leg);

      const foot = ellipsoid(4.2, 2.6, 10, this.plain);
      foot.position.set(side * offset, 2.4, 4.5);
      this.parts.add(foot);
    }

    // neck + head
    this.parts.add(new THREE.Mesh(toGeometry(buildLoft(neckSections(p))), this.plain));
    const head = ellipsoid(0.045 * H, 0.065 * H, 0.0575 * H, this.plain);
    head.position.set(0, layoutY(p, 0.935), 0.004 * H);
    this.parts.add(head);

    // arms swing out from the shoulder pivot (coloured by sleeve)
    const armMesh = buildLoft(armSections(p));
    const armColors = colorsFor(armMesh, H, [sleeveBand(p)], this.verdicts);
    const pivotX = shoulderHalfWidth(p) - ARM_PIVOT_INSET;
    const pivotY = layoutY(p, 0.805);
    const angle = armAngleRad(p);
    const forearmReach = armLength(p);
    const arms: THREE.Group[] = [];
    for (const side of [-1, 1]) {
      const arm = new THREE.Group();
      arm.position.set(side * pivotX, pivotY, 0);
      arm.rotation.z = side * angle;
      arm.add(new THREE.Mesh(toGeometry(armMesh, armColors), this.zoned));
      const hand = ellipsoid(2.6, 5.2, 1.9, this.plain);
      hand.position.y = -forearmReach - 4;
      arm.add(hand);
      this.parts.add(arm);
      arms.push(arm);
    }

    if (this.garment) this.addGarment(p, this.garment, arms);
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
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.setAttribute('aria-label', '3D mannequin');

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb9b4ab, 1.5));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2, 3, 4);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 0.8);
    rim.position.set(-3, 2, -3);
    this.scene.add(rim);

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(0.75, 64),
      new THREE.MeshBasicMaterial({ color: 0xdcd8d0, transparent: true, opacity: 0.7 }),
    );
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);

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
   * Zoom out if a figure of this height would no longer fit the frame. Never zooms in: that would make every
   * slider drag change the zoom, and `frame()` already resets the view when the height itself changes.
   */
  ensureFits(heightCm: number): void {
    if (heightCm > this.framedHeight + 0.5) this.frame(heightCm);
  }

  requestRender(): void {
    if (this.frameRequested) return;
    this.frameRequested = true;
    requestAnimationFrame(() => {
      this.frameRequested = false;
      this.renderer.render(this.scene, this.camera);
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
