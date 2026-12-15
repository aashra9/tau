import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface LabelStyle {
  color?: string;
  fontSize?: number;
  fontFamily?: string[] | string;
  fontStyle?: string;
  fontWeight?: string;
  opacity?: number;
}

interface SceneOptions {
  aspectRatio?: number[];
  autoScaling?: boolean[];
  axes?: boolean;
  axesLabels?: string[] | false;
  axesLabelsStyle?: LabelStyle[] | null;
  decimals?: number;
  frame?: boolean;
  projection?: string;
  theme?: string;
  viewpoint?: [number[], number] | false;
}

interface TextDesc extends LabelStyle {
  text: string;
  x: number;
  y: number;
  z: number;
}

interface PointDesc {
  point: number[];
  size?: number;
  color?: string;
  opacity?: number;
}

interface LineDesc {
  points: number[][];
  color?: string;
  opacity?: number;
}

interface SurfaceDesc {
  vertices: Vec3[];
  faces: number[][];
  color?: string;
  faceColors?: string[];
  opacity?: number;
  singleSide?: boolean;
  useFlatShading?: boolean;
  depthWrite?: boolean;
}

export interface Scene3dData {
  options?: SceneOptions;
  bounds: [Vec3, Vec3];
  lights?: Array<{ x: number; y: number; z: number; color?: string; parent?: string }>;
  ambient?: { color?: string };
  texts?: TextDesc[];
  points?: PointDesc[];
  lines?: LineDesc[];
  surfaces?: SurfaceDesc[];
}

/** Reject payloads that would build absurd geometry (memory/CPU exhaustion). */
const MAX_SCENE_ELEMENTS = 1_000_000;

/**
 * Parse a scene payload, returning null for anything malformed. Saved scenes
 * come from disk, so every array the builder indexes is validated here rather
 * than trusted.
 */
export function parseScene3d(data: string): Scene3dData | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const scene = parsed as Partial<Scene3dData>;
  if (!Array.isArray(scene.bounds) || scene.bounds.length !== 2) return null;
  const valid = scene.bounds.every(
    (bound) =>
      bound &&
      typeof bound === 'object' &&
      [bound.x, bound.y, bound.z].every(
        (value) => typeof value === 'number' && Number.isFinite(value),
      ),
  );
  if (!valid) return null;

  let elements = 0;
  const surfaces = Array.isArray(scene.surfaces) ? scene.surfaces : [];
  for (const surface of surfaces) {
    if (!surface || typeof surface !== 'object') return null;
    if (!Array.isArray(surface.vertices) || !Array.isArray(surface.faces)) return null;
    elements += surface.vertices.length;
    for (const face of surface.faces) {
      if (!Array.isArray(face)) return null;
      elements += face.length;
      // Out-of-range indices would index past the vertex list while building.
      if (
        face.some(
          (index) => !Number.isInteger(index) || index < 0 || index >= surface.vertices.length,
        )
      ) {
        return null;
      }
    }
  }
  const lines = Array.isArray(scene.lines) ? scene.lines : [];
  for (const line of lines) {
    if (!line || !Array.isArray(line.points)) return null;
    elements += line.points.length;
  }
  if (Array.isArray(scene.points)) elements += scene.points.length;
  if (Array.isArray(scene.texts)) elements += scene.texts.length;
  if (elements > MAX_SCENE_ELEMENTS) return null;

  return scene as Scene3dData;
}

export interface BuiltScene {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  target: THREE.Vector3;
  /** Resize the camera frustum after the container changed size. */
  updateAspect: (aspect: number) => void;
}

function colorOf(value: string | undefined, fallback: string): string {
  return value ?? fallback;
}

function addLabel(
  scene: THREE.Scene,
  text: string,
  x: number,
  y: number,
  z: number,
  style: LabelStyle,
  options: SceneOptions,
  midToCorner: number,
  orthographic: boolean,
): void {
  if (!text) return;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return;

  let color = typeof style.color === 'string' ? style.color : 'black';
  const fontSize = typeof style.fontSize === 'number' ? style.fontSize : 14;
  const rawFamily = style.fontFamily;
  const family = Array.isArray(rawFamily)
    ? rawFamily.map((font) => (/\s/.test(String(font)) ? `"${font}"` : String(font))).join(', ')
    : typeof rawFamily === 'string'
      ? rawFamily
      : 'monospace';
  const fontStyle = typeof style.fontStyle === 'string' ? style.fontStyle : 'normal';
  const fontWeight = typeof style.fontWeight === 'string' ? style.fontWeight : 'normal';
  const opacity = typeof style.opacity === 'number' ? style.opacity : 1;

  if (options.theme === 'dark' && (color === 'black' || color === '#000000')) color = 'white';

  const pixelRatio = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const font = [fontStyle, fontWeight, `${fontSize}px`, family].join(' ');

  context.font = font;
  let width = context.measureText(text).width;
  let height = fontSize;

  canvas.width = THREE.MathUtils.ceilPowerOfTwo(Math.max(1, width * pixelRatio));
  canvas.height = THREE.MathUtils.ceilPowerOfTwo(Math.max(1, height * pixelRatio));

  width = canvas.width / pixelRatio;
  height = canvas.height / pixelRatio;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;

  context.scale(pixelRatio, pixelRatio);
  context.fillStyle = color;
  context.font = font;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, width / 2, height / 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;

  const material = new THREE.SpriteMaterial({
    map: texture,
    sizeAttenuation: false,
    depthWrite: false,
  });
  if (opacity < 1) material.opacity = opacity;
  const sprite = new THREE.Sprite(material);
  sprite.position.set(x, y, z);

  const scale = orthographic ? midToCorner / 256 : 1 / 625;
  sprite.scale.set(scale * width, scale * height, 1);
  scene.add(sprite);
}

/** Build the three.js scene described by a Sage scene payload. */
export function buildScene(data: Scene3dData, aspect: number): BuiltScene {
  const options = data.options ?? {};
  const b: Vec3[] = [{ ...data.bounds[0] }, { ...data.bounds[1] }];
  if (b[0].x === b[1].x) {
    b[0].x -= 1;
    b[1].x += 1;
  }
  if (b[0].y === b[1].y) {
    b[0].y -= 1;
    b[1].y += 1;
  }
  if (b[0].z === b[1].z) {
    b[0].z -= 1;
    b[1].z += 1;
  }

  const xRange = b[1].x - b[0].x;
  const yRange = b[1].y - b[0].y;
  const zRange = b[1].z - b[0].z;
  const rxRange = Math.hypot(b[1].z - b[0].z, b[1].y - b[0].y);
  const ryRange = Math.hypot(b[1].x - b[0].x, b[1].z - b[0].z);
  const rzRange = Math.hypot(b[1].x - b[0].x, b[1].y - b[0].y);

  const aspectRatio = options.aspectRatio ?? [1, 1, 1];
  const a = [aspectRatio[0] ?? 1, aspectRatio[1] ?? 1, aspectRatio[2] ?? 1];
  const autoScaling = options.autoScaling ?? [false, false, false];
  const autoAspect = 2.5;
  if (xRange > autoAspect * rxRange && autoScaling[0]) a[0] = (autoAspect * rxRange) / xRange;
  if (yRange > autoAspect * ryRange && autoScaling[1]) a[1] = (autoAspect * ryRange) / yRange;
  if (zRange > autoAspect * rzRange && autoScaling[2]) a[2] = (autoAspect * rzRange) / zRange;

  const midToCorner =
    Math.sqrt(
      a[0] * a[0] * xRange * xRange + a[1] * a[1] * yRange * yRange + a[2] * a[2] * zRange * zRange,
    ) / 2;
  const mid = new THREE.Vector3(
    (b[0].x + b[1].x) / 2,
    (b[0].y + b[1].y) / 2,
    (b[0].z + b[1].z) / 2,
  );

  const scene = new THREE.Scene();
  const dark = options.theme === 'dark';
  const frameColor = dark ? 'white' : 'black';

  if (options.frame !== false) {
    const box = new THREE.Box3(
      new THREE.Vector3(a[0] * b[0].x, a[1] * b[0].y, a[2] * b[0].z),
      new THREE.Vector3(a[0] * b[1].x, a[1] * b[1].y, a[2] * b[1].z),
    );
    scene.add(new THREE.Box3Helper(box, frameColor));
  }

  if (options.axes) {
    scene.add(new THREE.AxesHelper(Math.min(a[0] * b[1].x, a[1] * b[1].y, a[2] * b[1].z)));
  }

  const projection = options.projection === 'orthographic' ? 'orthographic' : 'perspective';
  const nearClip = 0.01 * midToCorner;
  const farClip = 100 * midToCorner;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const camera: THREE.PerspectiveCamera | THREE.OrthographicCamera =
    projection === 'orthographic'
      ? new THREE.OrthographicCamera(-1, 1, 1, -1, -farClip, farClip)
      : new THREE.PerspectiveCamera(45, safeAspect, nearClip, farClip);
  const orthographic = camera instanceof THREE.OrthographicCamera;

  const updateAspect = (nextAspect: number) => {
    const value = Number.isFinite(nextAspect) && nextAspect > 0 ? nextAspect : 1;
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.aspect = value;
    } else {
      if (value > 1) {
        camera.top = midToCorner;
        camera.right = midToCorner * value;
      } else {
        camera.top = midToCorner / value;
        camera.right = midToCorner;
      }
      camera.bottom = -camera.top;
      camera.left = -camera.right;
    }
    camera.updateProjectionMatrix();
  };
  updateAspect(safeAspect);

  camera.up.set(0, 0, 1);
  camera.position.copy(mid);

  const sin8 = Math.sin(Math.PI / 8);
  const sin5 = Math.sin(Math.PI / 5);
  const cos5 = Math.cos(Math.PI / 5);
  const sin3 = Math.sin(Math.PI / 3);
  const cos3 = Math.cos(Math.PI / 3);
  const r = midToCorner / sin8;
  const offset = new THREE.Vector3(r * sin3 * cos5, r * sin3 * sin5, r * cos3);

  if (options.viewpoint) {
    const [axis, angle] = options.viewpoint;
    if (Array.isArray(axis) && axis.length === 3 && typeof angle === 'number') {
      const direction = new THREE.Vector3(axis[0], axis[1], axis[2]).normalize();
      const quaternion = new THREE.Quaternion()
        .setFromAxisAngle(direction, (angle * Math.PI) / 180)
        .invert();
      offset.set(0, 0, offset.length());
      offset.applyQuaternion(quaternion);
    }
  }
  camera.position.add(offset);

  for (const light of data.lights ?? []) {
    const directional = new THREE.DirectionalLight(colorOf(light.color, '#7f7f7f'), 1);
    directional.position.set(a[0] * light.x, a[1] * light.y, a[2] * light.z);
    if (light.parent === 'camera') {
      directional.target.position.copy(mid);
      scene.add(directional.target);
      camera.add(directional);
    } else {
      scene.add(directional);
    }
  }
  scene.add(new THREE.AmbientLight(colorOf(data.ambient?.color, '#7f7f7f'), 1));
  scene.add(camera);

  if (options.axesLabels) {
    const decimals = options.decimals ?? 2;
    const offsetRatio = 0.1;
    const labels = options.axesLabels;
    const styles = options.axesLabelsStyle ?? [{}, {}, {}];

    const xm = mid.x.toFixed(decimals);
    const xOffset = offsetRatio * a[1] * yRange;
    addLabel(
      scene,
      `${labels[0]}=${xm}`,
      a[0] * mid.x,
      a[1] * b[1].y + xOffset,
      a[2] * b[0].z,
      styles[0] ?? {},
      options,
      midToCorner,
      orthographic,
    );
    addLabel(
      scene,
      b[0].x.toFixed(decimals),
      a[0] * b[0].x,
      a[1] * b[1].y + xOffset,
      a[2] * b[0].z,
      styles[0] ?? {},
      options,
      midToCorner,
      orthographic,
    );
    addLabel(
      scene,
      b[1].x.toFixed(decimals),
      a[0] * b[1].x,
      a[1] * b[1].y + xOffset,
      a[2] * b[0].z,
      styles[0] ?? {},
      options,
      midToCorner,
      orthographic,
    );

    const ym = mid.y.toFixed(decimals);
    const yOffset = offsetRatio * a[0] * xRange;
    addLabel(
      scene,
      `${labels[1]}=${ym}`,
      a[0] * b[1].x + yOffset,
      a[1] * mid.y,
      a[2] * b[0].z,
      styles[1] ?? {},
      options,
      midToCorner,
      orthographic,
    );
    addLabel(
      scene,
      b[0].y.toFixed(decimals),
      a[0] * b[1].x + yOffset,
      a[1] * b[0].y,
      a[2] * b[0].z,
      styles[1] ?? {},
      options,
      midToCorner,
      orthographic,
    );
    addLabel(
      scene,
      b[1].y.toFixed(decimals),
      a[0] * b[1].x + yOffset,
      a[1] * b[1].y,
      a[2] * b[0].z,
      styles[1] ?? {},
      options,
      midToCorner,
      orthographic,
    );

    const zm = mid.z.toFixed(decimals);
    const zOffset = offsetRatio * a[1] * yRange;
    addLabel(
      scene,
      `${labels[2]}=${zm}`,
      a[0] * b[1].x,
      a[1] * b[0].y - zOffset,
      a[2] * mid.z,
      styles[2] ?? {},
      options,
      midToCorner,
      orthographic,
    );
    addLabel(
      scene,
      b[0].z.toFixed(decimals),
      a[0] * b[1].x,
      a[1] * b[0].y - zOffset,
      a[2] * b[0].z,
      styles[2] ?? {},
      options,
      midToCorner,
      orthographic,
    );
    addLabel(
      scene,
      b[1].z.toFixed(decimals),
      a[0] * b[1].x,
      a[1] * b[0].y - zOffset,
      a[2] * b[1].z,
      styles[2] ?? {},
      options,
      midToCorner,
      orthographic,
    );
  }

  for (const text of data.texts ?? []) {
    addLabel(
      scene,
      text.text,
      a[0] * text.x,
      a[1] * text.y,
      a[2] * text.z,
      text,
      options,
      midToCorner,
      orthographic,
    );
  }

  for (const point of data.points ?? []) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const context = canvas.getContext('2d');
    if (!context) continue;
    context.beginPath();
    context.arc(64, 64, 64, 0, 2 * Math.PI);
    context.fillStyle = colorOf(point.color, 'blue');
    context.fill();

    const texture = new THREE.CanvasTexture(canvas);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        [a[0] * point.point[0], a[1] * point.point[1], a[2] * point.point[2]],
        3,
      ),
    );
    const opacity = point.opacity ?? 1;
    const size = orthographic ? (point.size ?? 10) : (point.size ?? 10) / 100;
    const material = new THREE.PointsMaterial({
      size,
      map: texture,
      transparent: opacity < 1,
      opacity,
      alphaTest: 0.1,
    });
    scene.add(new THREE.Points(geometry, material));
  }

  for (const line of data.lines ?? []) {
    const positions: number[] = [];
    for (const vertex of line.points) {
      positions.push(a[0] * vertex[0], a[1] * vertex[1], a[2] * vertex[2]);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const opacity = line.opacity ?? 1;
    const material = new THREE.LineBasicMaterial({
      color: colorOf(line.color, 'blue'),
      transparent: opacity < 1,
      opacity,
    });
    scene.add(new THREE.Line(geometry, material));
  }

  for (const surface of data.surfaces ?? []) {
    if (!surface.vertices?.length || !surface.faces?.length) continue;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const faceColors = surface.faceColors;
    const flat = !!surface.useFlatShading;

    if (faceColors) {
      for (let faceIndex = 0; faceIndex < surface.faces.length; faceIndex += 1) {
        const face = surface.faces[faceIndex];
        const color = new THREE.Color(faceColors[faceIndex] ?? '#ffffff');
        for (let j = 0; j < face.length - 2; j += 1) {
          for (const index of [face[0], face[j + 1], face[j + 2]]) {
            const vertex = surface.vertices[index];
            positions.push(a[0] * vertex.x, a[1] * vertex.y, a[2] * vertex.z);
            colors.push(color.r, color.g, color.b);
          }
        }
      }
    } else {
      for (const vertex of surface.vertices) {
        positions.push(a[0] * vertex.x, a[1] * vertex.y, a[2] * vertex.z);
      }
      for (const face of surface.faces) {
        for (let j = 0; j < face.length - 2; j += 1) {
          indices.push(face[0], face[j + 1], face[j + 2]);
        }
      }
    }

    let geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    if (faceColors) {
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geometry.computeVertexNormals();
    } else {
      geometry.setIndex(indices);
      if (flat) geometry = geometry.toNonIndexed();
      geometry.computeVertexNormals();
    }

    const opacity = surface.opacity ?? 1;
    const transparent = opacity < 1;
    const material = new THREE.MeshPhongMaterial({
      side: surface.singleSide ? THREE.FrontSide : THREE.DoubleSide,
      color: faceColors ? 'white' : colorOf(surface.color, 'green'),
      vertexColors: !!faceColors,
      transparent,
      opacity,
      shininess: 20,
      flatShading: flat,
      depthWrite: surface.depthWrite ?? !transparent,
    });
    scene.add(new THREE.Mesh(geometry, material));
  }

  return { scene, camera, target: mid, updateAspect };
}

function disposeScene(scene: THREE.Scene): void {
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : mesh.material
        ? [mesh.material]
        : [];
    for (const material of materials) {
      const map = (material as THREE.MeshBasicMaterial).map;
      map?.dispose?.();
      material.dispose?.();
    }
  });
}

/**
 * Interactive 3D output rendered natively in Tau. Sage sends the scene as
 * JSON, so no HTML or script from the runtime is ever executed.
 */
export function Scene3d({ data }: { data: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const parsed = parseScene3d(data);
    if (!parsed) {
      setError('Could not read the 3D scene data.');
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setError('Interactive 3D output needs WebGL, which is not available here.');
      return;
    }
    setError('');

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    renderer.setClearColor(parsed.options?.theme === 'dark' ? 0x000000 : 0xffffff, 1);
    container.appendChild(renderer.domElement);

    const { scene, camera, target, updateAspect } = buildScene(parsed, width / height);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(target);
    controls.update();

    const render = () => renderer.render(scene, camera);
    controls.addEventListener('change', render);

    const resize = () => {
      const nextWidth = Math.max(1, container.clientWidth);
      const nextHeight = Math.max(1, container.clientHeight);
      renderer.setSize(nextWidth, nextHeight, false);
      updateAspect(nextWidth / nextHeight);
      render();
    };
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    observer?.observe(container);
    window.addEventListener('resize', resize);
    render();

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      controls.removeEventListener('change', render);
      controls.dispose();
      disposeScene(scene);
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [data]);

  return (
    <div className="output-scene" ref={containerRef} role="img" aria-label="Interactive 3D output">
      {error && <p className="output-scene-error">{error}</p>}
    </div>
  );
}
