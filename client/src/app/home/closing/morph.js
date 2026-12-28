import { BufferAttribute, BufferGeometry, PerspectiveCamera, Points, Scene, ShaderMaterial, WebGLRenderer } from "three";
import { DISTANCE, HEIGHT, WIDTH } from "../hero/sample";

// The brand mark's faces from Brand.js, on its 36-unit grid: corners, depth, opacity, weight.
const faces = [
  [[[11, 2], [30, 2], [25, 11], [6, 11]], -30, .62, 170],
  [[[11, 25], [30, 25], [25, 34], [6, 34]], -30, .62, 170],
  [[[11, 2], [6, 11], [25, 34], [30, 25]], 90, 1, 330],
];
const SCALE = 27;

function markPoints(count) {
  const points = [], total = faces.reduce((sum, f) => sum + f[3], 0);
  let seed = 77;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (const [[a, b, , d], z, alpha, weight] of faces) {
    const share = Math.round(count * weight / total);
    for (let i = 0; i < share; i++) {
      const u = random(), v = random();
      const x = a[0] + (b[0] - a[0]) * u + (d[0] - a[0]) * v, y = a[1] + (b[1] - a[1]) * u + (d[1] - a[1]) * v;
      points.push([(x - 18) * SCALE, (18 - y) * SCALE, z + (random() - .5) * 40, alpha]);
    }
  }
  while (points.length < count) points.push(points[Math.floor(random() * points.length)]);
  return points.slice(0, count);
}

const vertexShader = `
  attribute vec3 trait;
  attribute vec4 mark;
  uniform float morph, diameter;
  varying float alpha;
  void main() {
    float seed = trait.y;
    float t = smoothstep(0., 1., clamp(morph * 1.5 - seed * .28 - (position.x / 1536. + .5) * .22, 0., 1.));
    vec3 p = mix(position, mark.xyz, t);
    float arc = sin(t * 3.14159);
    p += vec3(sin(seed * 617.) * 90., cos(seed * 1147.) * 120., 260. * sin(seed * 957.)) * arc;
    vec4 eye = modelViewMatrix * vec4(p, 1.);
    gl_Position = projectionMatrix * eye;
    gl_PointSize = max(1., diameter * (.7 + seed * .6) * ${DISTANCE.toFixed(1)} / -eye.z);
    alpha = mix(.12 + trait.x * .82, mark.w, t);
  }`;
const fragmentShader = `
  varying float alpha;
  void main() {
    float radius = length(gl_PointCoord - .5);
    if (radius > .5) discard;
    gl_FragColor = vec4(1., 1., 1., alpha * (1. - smoothstep(.34, .5, radius)));
  }`;

export function createMorph(canvas, data, onLost) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const context = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false });
  if (!context) throw new Error("WebGL unavailable");
  const renderer = new WebGLRenderer({ canvas, context, alpha: true });
  const camera = new PerspectiveCamera(2 * Math.atan(HEIGHT * .54 / DISTANCE) * 180 / Math.PI, WIDTH / HEIGHT, 100, 6000);
  camera.position.z = DISTANCE;

  // Pair both shapes from left to right so the points stream instead of crossing.
  const order = Array.from({ length: data.count }, (_, i) => i).sort((a, b) => data.positions[a * 3] - data.positions[b * 3]);
  const targets = markPoints(data.count).sort((a, b) => a[0] - b[0]);
  const mark = new Float32Array(data.count * 4);
  order.forEach((index, i) => mark.set(targets[i], index * 4));

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(data.positions, 3));
  geometry.setAttribute("trait", new BufferAttribute(data.traits, 3));
  geometry.setAttribute("mark", new BufferAttribute(mark, 4));
  const uniforms = { morph: { value: 0 }, diameter: { value: 1 } };
  const material = new ShaderMaterial({ vertexShader, fragmentShader, uniforms, transparent: true, depthTest: false, depthWrite: false });
  const cloud = new Points(geometry, material);
  cloud.frustumCulled = false;
  const scene = new Scene();
  scene.add(cloud);

  let raf = 0, last = 0, visible = false, goal = 0;
  const request = () => { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(render); };
  function render(now) {
    raf = 0;
    const dt = Math.min(48, now - (last || now));
    last = now;
    const target = reduced.matches ? 1 : goal;
    uniforms.morph.value += (target - uniforms.morph.value) * (reduced.matches ? 1 : 1 - Math.exp(-dt / 160));
    cloud.rotation.y = -.34 * Math.sin(uniforms.morph.value * Math.PI);
    renderer.render(scene, camera);
    if (Math.abs(target - uniforms.morph.value) > .0006) request();
    else last = 0;
  }
  // The turn from street to mark follows the canvas through the viewport.
  function track() {
    const box = canvas.getBoundingClientRect();
    goal = Math.min(1, Math.max(0, (innerHeight * .74 - box.top - box.height * .3) / (innerHeight * .4)));
    if (scrollY + innerHeight > document.documentElement.scrollHeight - 60) goal = 1;
    request();
  }
  function resize() {
    const w = Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2));
    if (!w) return;
    renderer.setSize(w, Math.round(w / 1.5), false);
    uniforms.diameter.value = Math.max(1.3, w * 1.05 / Math.sqrt(data.count));
    track();
  }
  const size = new ResizeObserver(resize);
  const visibility = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; last = 0; request(); });
  const lost = event => { event.preventDefault(); onLost(); };
  resize();
  size.observe(canvas);
  visibility.observe(canvas);
  addEventListener("scroll", track, { passive: true });
  document.addEventListener("visibilitychange", request);
  canvas.addEventListener("webglcontextlost", lost);
  return () => {
    cancelAnimationFrame(raf);
    visible = false;
    size.disconnect();
    visibility.disconnect();
    removeEventListener("scroll", track);
    document.removeEventListener("visibilitychange", request);
    canvas.removeEventListener("webglcontextlost", lost);
    geometry.dispose();
    material.dispose();
    renderer.dispose();
  };
}
