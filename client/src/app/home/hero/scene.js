import { BufferAttribute, BufferGeometry, PerspectiveCamera, Points, Scene, ShaderMaterial, Vector3, WebGLRenderer } from "three";
import { DISTANCE, HEIGHT, WIDTH } from "./sample";

// The canvas extends past the illustration so rotated points are never cropped.
export const PADDING = .14;
export const VIEWS = ["original", "cloud", "detection", "segmentation", "features"];

export const PALETTE = ["#0a1f8c", "#2254ed", "#9dbcff", "#4a9dff", "#061457", "#1a78d6"];
const rgb = hex => new Vector3(...[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255));

const vertexShader = `
  attribute vec3 trait;
  uniform float progress, diameter, segment, recede;
  uniform vec3 palette[6];
  varying vec4 pigment;
  void main() {
    float ink = trait.x, seed = trait.y;
    float wave = (position.x / 1536. + .5) * .5 + seed * .16;
    float t = clamp((progress * 1.2 - wave) / .54, 0., 1.);
    t = 1. - pow(1. - t, 3.);
    vec3 drift = vec3(sin(seed * 617.), cos(seed * 1147.), sin(seed * 957.));
    vec3 p = position + drift * vec3(420., 300., 700.) * (1. - t);
    vec4 eye = modelViewMatrix * vec4(p, 1.);
    gl_Position = projectionMatrix * eye;
    float near = clamp((eye.z + ${DISTANCE.toFixed(1)} + 480.) / 780., 0., 1.);
    float size = diameter * (.6 + seed * .62) * (${DISTANCE.toFixed(1)} / -eye.z);
    gl_PointSize = max(1., size * (.55 + .45 * t) * (1. + segment * .5) * (1. - recede * .22));
    vec3 blue = mix(vec3(.38, .62, 1.), vec3(.03, .15, .84), near);
    blue = mix(blue, vec3(.01, .045, .43), smoothstep(.8, 1., ink) * .55);
    vec3 mask = palette[int(trait.z + .5)];
    mask = mix(mask, vec3(1.), (1. - ink) * .22);
    vec3 color = mix(blue, mask, segment);
    color = mix(color, vec3(.6, .72, 1.), recede * .82);
    float alpha = mix(.2 + .78 * ink, .92, segment);
    pigment = vec4(color, alpha * (.35 + .65 * t) * (1. - recede * .3));
  }`;

const fragmentShader = `
  varying vec4 pigment;
  void main() {
    float radius = length(gl_PointCoord - .5);
    if (radius > .5) discard;
    gl_FragColor = vec4(pigment.rgb, pigment.a * (1. - smoothstep(.32, .5, radius)));
  }`;

const targets = { original: [0, 0], cloud: [0, 0], detection: [0, .62], segmentation: [1, 0], features: [0, 1] };

export function createScene(canvas, data, { onFrame, onLost }) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const context = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, powerPreference: "high-performance" });
  if (!context) throw new Error("WebGL unavailable");
  const renderer = new WebGLRenderer({ canvas, context, alpha: true });
  const fov = 2 * Math.atan(HEIGHT * (.5 + PADDING) / DISTANCE) * 180 / Math.PI;
  const camera = new PerspectiveCamera(fov, WIDTH / HEIGHT, 100, 6000);
  camera.position.z = DISTANCE;

  const uniforms = {
    progress: { value: reduced.matches ? 1 : 0 }, diameter: { value: 1 },
    segment: { value: 0 }, recede: { value: 0 }, palette: { value: PALETTE.map(rgb) },
  };
  const material = new ShaderMaterial({ vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, depthTest: false });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(data.positions, 3));
  geometry.setAttribute("trait", new BufferAttribute(data.traits, 3));
  const cloud = new Points(geometry, material);
  cloud.frustumCulled = false;
  const scene = new Scene();
  scene.add(cloud);

  let raf = 0, last = 0, visible = false, idle = 0, view = "cloud";
  let hover = [0, 0], held = [0, 0], drag = null;

  // Mirrors the camera, returning illustration pixels for the SVG overlay.
  function project([x, y, z]) {
    const cy = Math.cos(cloud.rotation.y), sy = Math.sin(cloud.rotation.y);
    const cx = Math.cos(cloud.rotation.x), sx = Math.sin(cloud.rotation.x);
    const x1 = x * cy + z * sy, z1 = z * cy - x * sy;
    const y1 = y * cx - z1 * sx, z2 = y * sx + z1 * cx;
    const scale = DISTANCE / (DISTANCE - z2);
    return [WIDTH / 2 + x1 * scale, HEIGHT / 2 - y1 * scale];
  }

  function request() {
    if (!raf && visible && !document.hidden) raf = requestAnimationFrame(render);
  }

  function render(now) {
    raf = 0;
    const dt = Math.min(48, now - (last || now));
    last = now;
    idle += dt;
    const still = reduced.matches;
    uniforms.progress.value = still ? 1 : Math.min(1, uniforms.progress.value + dt / 2300);
    const [segment, recede] = targets[view];
    const mix = still ? 1 : 1 - Math.exp(-dt / 130);
    uniforms.segment.value += (segment - uniforms.segment.value) * mix;
    uniforms.recede.value += (recede - uniforms.recede.value) * mix;

    // A slow camera sway that stops by itself; nothing renders once it has settled.
    const swaying = !still && !drag && view !== "original" && idle < 14000;
    const sway = swaying ? Math.sin(idle / 2100) * .1 * Math.min(1, (14000 - idle) / 3000) : 0;
    const yaw = view === "original" ? 0 : held[0] + hover[0] + sway;
    const pitch = view === "original" ? 0 : held[1] + hover[1] + sway * .3;
    const ease = still ? 1 : 1 - Math.exp(-dt / (drag ? 45 : 170));
    cloud.rotation.y += (yaw - cloud.rotation.y) * ease;
    cloud.rotation.x += (pitch - cloud.rotation.x) * ease;
    renderer.render(scene, camera);
    onFrame({ project, progress: uniforms.progress.value, yaw: cloud.rotation.y, pitch: cloud.rotation.x });

    const settling = Math.abs(cloud.rotation.y - yaw) + Math.abs(cloud.rotation.x - pitch)
      + Math.abs(uniforms.segment.value - segment) + Math.abs(uniforms.recede.value - recede) > .0008;
    if (uniforms.progress.value < 1 || swaying || settling) request();
    else last = 0;
  }

  function resize() {
    const w = Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2));
    if (!w) return;
    renderer.setSize(w, Math.round(w / 1.5), false);
    uniforms.diameter.value = Math.max(1.15, w / (1 + PADDING * 2) * .82 / Math.sqrt(data.count));
    request();
  }

  const size = new ResizeObserver(resize);
  const visibility = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; last = 0; request(); });
  const lost = event => { event.preventDefault(); onLost(); };
  resize();
  size.observe(canvas);
  visibility.observe(canvas);
  canvas.addEventListener("webglcontextlost", lost);
  document.addEventListener("visibilitychange", request);

  return {
    setView(next) { view = next; idle = 0; request(); },
    replay() { uniforms.progress.value = reduced.matches ? 1 : 0; held = [0, 0]; idle = 0; request(); },
    hover(x, y) {
      if (reduced.matches || drag) return;
      hover = [x * .34, y * .2];
      idle = Math.max(idle, 11000);
      request();
    },
    grab(x, y) { drag = { x, y, from: held }; },
    pull(x, y) {
      if (!drag) return;
      const bound = (v, m) => Math.max(-m, Math.min(m, v));
      held = [bound(drag.from[0] + (x - drag.x) * 1.5, .95), bound(drag.from[1] + (y - drag.y) * .9, .5)];
      request();
    },
    release() { drag = null; request(); },
    leave() { hover = [0, 0]; request(); },
    destroy() {
      cancelAnimationFrame(raf);
      visible = false;
      size.disconnect();
      visibility.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      document.removeEventListener("visibilitychange", request);
      geometry.dispose();
      material.dispose();
      renderer.dispose();
    },
  };
}

// Without WebGL, draw the same labelled samples head-on with a 2D canvas.
export function drawStatic(canvas, data, view) {
  const pad = 1 + PADDING * 2, w = 1200, h = 800;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  for (let i = 0; i < data.count; i++) {
    const [x, y, z] = data.positions.subarray(i * 3, i * 3 + 3);
    const scale = DISTANCE / (DISTANCE - z) / pad;
    const [ink, , part] = data.traits.subarray(i * 3, i * 3 + 3);
    ctx.globalAlpha = view === "segmentation" ? .9 : view === "cloud" ? .25 + ink * .7 : .35;
    ctx.fillStyle = view === "segmentation" ? PALETTE[part] : view === "cloud" ? "#1b46e0" : "#9db8ff";
    ctx.fillRect(w / 2 + x * scale * w / WIDTH, h / 2 - y * scale * h / HEIGHT, 2, 2);
  }
}
