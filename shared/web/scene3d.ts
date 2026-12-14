// 3D scenes (resource kind "scene"): plants, warehouses, lines and yards drawn from boxes, cylinders, spheres, floors and
// labels, coloured live from business data. Plain WebGL (no library: nothing is downloaded at run time), used by
// the IDE's Scene studio (editing, preview) and the Eagle App Runtime (scene screens). Eagle Engine checks the content
// (resources/visuals.js); x and z lie on the floor, y is up, sizes in metres.
export interface SceneBind { table: string; column: string; key?: Record<string, any>; filters?: { column: string; op?: string; value?: any }[]; agg?: string; label?: string; unit?: string }
export interface SceneObject {
  id: string; type: 'box' | 'cylinder' | 'sphere' | 'floor' | 'label'; name?: string;
  x?: number; y?: number; z?: number; w?: number; h?: number; d?: number; rotY?: number;
  color?: string; opacity?: number; text?: string; showValue?: boolean;
  bind?: SceneBind; thresholds?: { min: number; color: string }[];
}
export interface SceneCamera { yaw: number; pitch: number; distance: number; target: [number, number, number] }
export interface SceneContent { title?: string; background?: string; grid?: { size?: number; step?: number } | false; camera?: Partial<SceneCamera>; refreshSec?: number; objects: SceneObject[] }
export interface SceneValue { value: any; color?: string | null; error?: string }
export type SceneValues = Record<string, SceneValue>;

export const OBJECT_TYPES: SceneObject['type'][] = ['box', 'cylinder', 'sphere', 'floor', 'label'];
export const DEFAULT_CAMERA: SceneCamera = { yaw: 0.7, pitch: 0.55, distance: 30, target: [0, 0, 0] };

// ---------------------------------------------------------------- data
// The value each bound object shows: one column of one row (key / filters), or an aggregate over the matching rows.
export function bindingQuery(b: SceneBind): any {
  const f = (b.filters || []).filter((x) => x && x.column).map((x) => ({ column: x.column, op: x.op || 'eq', value: x.value }));
  Object.keys(b.key || {}).forEach((k) => f.push({ column: k, op: 'eq', value: (b.key as any)[k] }));
  if (b.agg) return { table: b.table, aggregates: [{ fn: b.agg, column: b.agg === 'count' ? '*' : b.column, as: 'value' }], filters: f, limit: 1 };
  return { table: b.table, fields: [b.column], filters: f, limit: 1 };
}
export function colourFor(o: SceneObject, value: any): string | null {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !isFinite(n) || !o.thresholds || !o.thresholds.length) return null;
  const hit = o.thresholds.slice().sort((a, b) => a.min - b.min).filter((t) => n >= t.min).pop();
  return hit ? hit.color : null;
}
// Loads the values of every bound object (same queries run once).
export async function loadSceneValues(content: SceneContent, query: (spec: any) => Promise<{ items: any[] }>): Promise<SceneValues> {
  const out: SceneValues = {};
  const runs: Record<string, Promise<any>> = {};
  await Promise.all((content.objects || []).filter((o) => o.bind && o.bind.table && o.bind.column).map(async (o) => {
    const spec = bindingQuery(o.bind!);
    const k = JSON.stringify(spec);
    if (!runs[k]) runs[k] = query(spec);
    try {
      const r = await runs[k];
      const row = r.items[0];
      const value = row ? (o.bind!.agg ? row.value : row[o.bind!.column]) : null;
      out[o.id] = { value, color: colourFor(o, value) };
    } catch (e: any) { out[o.id] = { value: null, error: (e && e.message) || String(e) }; }
  }));
  return out;
}
export function valueText(o: SceneObject, v?: SceneValue): string {
  if (!v) return '';
  if (v.error) return '!';
  if (v.value === null || v.value === undefined) return '–';
  const n = Number(v.value);
  const s = typeof v.value === 'number' || (v.value !== '' && isFinite(n)) ? (Math.round(n * 100) / 100).toLocaleString() : String(v.value);
  return s + (o.bind && o.bind.unit ? ' ' + o.bind.unit : '');
}

// ---------------------------------------------------------------- matrices (column-major, WebGL order)
type M4 = Float32Array;
function m4(): M4 { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; }
function mul(a: M4, b: M4): M4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; }
  return o;
}
function perspective(fovy: number, aspect: number, near: number, far: number): M4 {
  const f = 1 / Math.tan(fovy / 2); const m = new Float32Array(16);
  m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = (2 * far * near) / (near - far);
  return m;
}
type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function lookAt(eye: V3, at: V3, up: V3): M4 {
  const z = norm(sub(eye, at)); const x = norm(cross(up, z)); const y = cross(z, x); const m = m4();
  m[0] = x[0]; m[4] = x[1]; m[8] = x[2]; m[1] = y[0]; m[5] = y[1]; m[9] = y[2]; m[2] = z[0]; m[6] = z[1]; m[10] = z[2];
  m[12] = -dot(x, eye); m[13] = -dot(y, eye); m[14] = -dot(z, eye);
  return m;
}
// Object placement: translate * rotateY * scale (the unit meshes span -0.5..0.5).
function placement(o: SceneObject): M4 {
  const s = sizeOf(o); const c = Math.cos(o.rotY || 0); const sn = Math.sin(o.rotY || 0); const m = m4();
  m[0] = c * s[0]; m[2] = -sn * s[0]; m[5] = s[1]; m[8] = sn * s[2]; m[10] = c * s[2];
  m[12] = o.x || 0; m[13] = (o.y || 0) + s[1] / 2; m[14] = o.z || 0;
  return m;
}
export function sizeOf(o: SceneObject): V3 {
  if (o.type === 'floor') return [o.w || 10, 0.05, o.d || 10];
  return [o.w || 1, o.h || 1, o.d || o.w || 1];
}
function hexRgb(h: string | undefined, fb: V3): V3 {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h || '');
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : fb;
}
const DEFAULT_COLOR: Record<string, string> = { box: '#7d8fa6', cylinder: '#5f8fbf', sphere: '#c9a227', floor: '#d6dbe3', label: '#000000' };

// ---------------------------------------------------------------- meshes
interface Mesh { buf: WebGLBuffer; count: number }
function boxData(): number[] {
  const v: number[] = [];
  const face = (n: V3, a: V3, b: V3, c: V3, d: V3) => [a, b, c, a, c, d].forEach((p) => v.push(p[0], p[1], p[2], n[0], n[1], n[2]));
  const h = 0.5;
  face([0, 0, 1], [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]);
  face([0, 0, -1], [h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h]);
  face([1, 0, 0], [h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h]);
  face([-1, 0, 0], [-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h]);
  face([0, 1, 0], [-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h]);
  face([0, -1, 0], [-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]);
  return v;
}
function cylinderData(seg: number): number[] {
  const v: number[] = []; const r = 0.5; const h = 0.5;
  const push = (p: V3, n: V3) => v.push(p[0], p[1], p[2], n[0], n[1], n[2]);
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2; const a1 = ((i + 1) / seg) * Math.PI * 2;
    const p0: V3 = [Math.cos(a0) * r, 0, Math.sin(a0) * r]; const p1: V3 = [Math.cos(a1) * r, 0, Math.sin(a1) * r];
    const n0: V3 = [Math.cos(a0), 0, Math.sin(a0)]; const n1: V3 = [Math.cos(a1), 0, Math.sin(a1)];
    push([p0[0], -h, p0[2]], n0); push([p1[0], h, p1[2]], n1); push([p1[0], -h, p1[2]], n1);
    push([p0[0], -h, p0[2]], n0); push([p0[0], h, p0[2]], n0); push([p1[0], h, p1[2]], n1);
    push([0, h, 0], [0, 1, 0]); push([p1[0], h, p1[2]], [0, 1, 0]); push([p0[0], h, p0[2]], [0, 1, 0]);
    push([0, -h, 0], [0, -1, 0]); push([p0[0], -h, p0[2]], [0, -1, 0]); push([p1[0], -h, p1[2]], [0, -1, 0]);
  }
  return v;
}
function sphereData(lat: number, lon: number): number[] {
  const v: number[] = [];
  const pt = (i: number, j: number): V3 => { const t = (i / lat) * Math.PI; const p = (j / lon) * Math.PI * 2; return [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)]; };
  const push = (n: V3) => v.push(n[0] * 0.5, n[1] * 0.5, n[2] * 0.5, n[0], n[1], n[2]);
  for (let i = 0; i < lat; i++) for (let j = 0; j < lon; j++) {
    const a = pt(i, j); const b = pt(i + 1, j); const c = pt(i + 1, j + 1); const d = pt(i, j + 1);
    push(a); push(c); push(b); push(a); push(d); push(c);
  }
  return v;
}

const VS = 'attribute vec3 p;attribute vec3 n;uniform mat4 mvp;uniform mat4 model;varying vec3 vn;void main(){vn=mat3(model)*n;gl_Position=mvp*vec4(p,1.0);}';
const FS = 'precision mediump float;varying vec3 vn;uniform vec3 color;uniform float alpha;uniform float lit;uniform float hi;' +
  'void main(){vec3 L=normalize(vec3(0.45,0.85,0.3));float d=max(dot(normalize(vn),L),0.0);vec3 c=lit>0.5?color*(0.45+0.6*d):color;c=mix(c,vec3(1.0,0.85,0.2),hi*0.35);gl_FragColor=vec4(c,alpha);}';

export interface SceneViewOptions {
  onPick?(id: string | null): void;
  // IDE: dragging the selected object moves it on the floor (x, z snapped to `snap` metres).
  onMove?(id: string, x: number, z: number): void;
  snap?: number;
  onCamera?(c: SceneCamera): void;
}

// A scene drawn on a canvas, with an HTML layer for labels. The caller owns both elements.
export class SceneView {
  canvas: HTMLCanvasElement; overlay: HTMLElement; opts: SceneViewOptions;
  gl: WebGLRenderingContext | null; error: string | null = null;
  content: SceneContent = { objects: [] }; values: SceneValues = {}; selected: string | null = null;
  camera: SceneCamera = Object.assign({}, DEFAULT_CAMERA);
  private prog: WebGLProgram | null = null; private meshes: Record<string, Mesh> = {}; private grid: Mesh | null = null;
  private loc: any = {}; private frame = 0; private labels: Record<string, HTMLElement> = {};
  private drag: { x: number; y: number; mode: 'orbit' | 'pan' | 'move'; moved: boolean; id?: string; pinch?: number } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private ro: ResizeObserver | null = null;
  private view: M4 = m4(); private proj: M4 = m4();

  constructor(canvas: HTMLCanvasElement, overlay: HTMLElement, opts?: SceneViewOptions) {
    this.canvas = canvas; this.overlay = overlay; this.opts = opts || {};
    this.gl = (canvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: true }) || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!this.gl) { this.error = 'This device cannot draw 3D (WebGL is not available)'; return; }
    this.init();
    canvas.addEventListener('pointerdown', this.down); canvas.addEventListener('pointermove', this.move);
    canvas.addEventListener('pointerup', this.up); canvas.addEventListener('pointercancel', this.up);
    canvas.addEventListener('wheel', this.wheel, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.ro = new ResizeObserver(() => this.redraw()); this.ro.observe(canvas);
  }

  private init() {
    const gl = this.gl!;
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader'); return s; };
    const p = gl.createProgram()!; gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
    this.prog = p;
    this.loc = { p: gl.getAttribLocation(p, 'p'), n: gl.getAttribLocation(p, 'n'), mvp: gl.getUniformLocation(p, 'mvp'), model: gl.getUniformLocation(p, 'model'), color: gl.getUniformLocation(p, 'color'), alpha: gl.getUniformLocation(p, 'alpha'), lit: gl.getUniformLocation(p, 'lit'), hi: gl.getUniformLocation(p, 'hi') };
    const mk = (data: number[]): Mesh => { const b = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); return { buf: b, count: data.length / 6 }; };
    const box = mk(boxData());
    this.meshes = { box, floor: box, cylinder: mk(cylinderData(32)), sphere: mk(sphereData(14, 24)) };
  }

  setContent(c: SceneContent, keepCamera?: boolean) {
    this.content = c || { objects: [] };
    if (!keepCamera) this.camera = Object.assign({}, DEFAULT_CAMERA, c && c.camera ? c.camera : {}) as SceneCamera;
    this.buildGrid(); this.redraw();
  }
  setValues(v: SceneValues) { this.values = v || {}; this.redraw(); }
  setSelected(id: string | null) { this.selected = id; this.redraw(); }
  setCamera(c: Partial<SceneCamera>) { this.camera = Object.assign({}, this.camera, c); this.redraw(); }
  // Frames every object (camera target at their centre, distance to see them all).
  fit() {
    const os = (this.content.objects || []).filter((o) => o.type !== 'label');
    if (!os.length) { this.setCamera({ target: [0, 0, 0], distance: 30 }); return; }
    let lo: V3 = [Infinity, Infinity, Infinity]; let hi: V3 = [-Infinity, -Infinity, -Infinity];
    os.forEach((o) => { const s = sizeOf(o); const r = Math.max(s[0], s[2]) / 2; const p: V3 = [o.x || 0, o.y || 0, o.z || 0]; lo = [Math.min(lo[0], p[0] - r), Math.min(lo[1], p[1]), Math.min(lo[2], p[2] - r)]; hi = [Math.max(hi[0], p[0] + r), Math.max(hi[1], p[1] + s[1]), Math.max(hi[2], p[2] + r)]; });
    const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 2);
    this.setCamera({ target: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 4, (lo[2] + hi[2]) / 2], distance: span * 1.6 });
    if (this.opts.onCamera) this.opts.onCamera(this.camera);
  }

  private buildGrid() {
    const gl = this.gl; if (!gl) return;
    const g = this.content.grid;
    if (g === false) { this.grid = null; return; }
    const size = (g && g.size) || 60; const step = (g && g.step) || 2; const v: number[] = [];
    for (let i = -size / 2; i <= size / 2 + 1e-9; i += step) { v.push(i, 0, -size / 2, 0, 1, 0, i, 0, size / 2, 0, 1, 0, -size / 2, 0, i, 0, 1, 0, size / 2, 0, i, 0, 1, 0); }
    const b = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    this.grid = { buf: b, count: v.length / 6 };
  }

  private eye(): V3 {
    const c = this.camera; const cp = Math.cos(c.pitch);
    return [c.target[0] + c.distance * cp * Math.sin(c.yaw), c.target[1] + c.distance * Math.sin(c.pitch), c.target[2] + c.distance * cp * Math.cos(c.yaw)];
  }

  // One draw per frame; a hidden page gets no animation frames, so it draws on a timer (labels stay placed for printing).
  redraw() {
    if (this.frame) return;
    const run = () => { this.frame = 0; this.draw(); };
    this.frame = document.hidden ? -(window.setTimeout(run, 16)) : requestAnimationFrame(run);
  }

  draw() {
    const gl = this.gl; if (!gl || !this.prog) { this.placeLabels(); return; }
    const w = this.canvas.clientWidth || 300; const h = this.canvas.clientHeight || 200; const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) { this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr); }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const bg = hexRgb(this.content.background, [0.93, 0.95, 0.97]);
    gl.clearColor(bg[0], bg[1], bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.useProgram(this.prog);
    this.proj = perspective(Math.PI / 4, w / h, 0.1, Math.max(500, this.camera.distance * 20));
    this.view = lookAt(this.eye(), this.camera.target, [0, 1, 0]);
    const vp = mul(this.proj, this.view);
    const L = this.loc;
    const bind = (m: Mesh) => { gl.bindBuffer(gl.ARRAY_BUFFER, m.buf); gl.enableVertexAttribArray(L.p); gl.vertexAttribPointer(L.p, 3, gl.FLOAT, false, 24, 0); gl.enableVertexAttribArray(L.n); gl.vertexAttribPointer(L.n, 3, gl.FLOAT, false, 24, 12); };
    if (this.grid) {
      bind(this.grid); const id = m4();
      gl.uniformMatrix4fv(L.mvp, false, vp); gl.uniformMatrix4fv(L.model, false, id);
      gl.uniform3fv(L.color, [bg[0] * 0.78, bg[1] * 0.8, bg[2] * 0.84]); gl.uniform1f(L.alpha, 1); gl.uniform1f(L.lit, 0); gl.uniform1f(L.hi, 0);
      gl.drawArrays(gl.LINES, 0, this.grid.count);
    }
    const eye = this.eye();
    const solid = (this.content.objects || []).filter((o) => o.type !== 'label');
    const opaque = solid.filter((o) => (o.opacity === undefined ? 1 : o.opacity) >= 1);
    const clear = solid.filter((o) => (o.opacity === undefined ? 1 : o.opacity) < 1)
      .sort((a, b) => Math.hypot((b.x || 0) - eye[0], (b.z || 0) - eye[2]) - Math.hypot((a.x || 0) - eye[0], (a.z || 0) - eye[2]));
    const drawOne = (o: SceneObject) => {
      const mesh = this.meshes[o.type]; if (!mesh) return;
      const model = placement(o); bind(mesh);
      gl.uniformMatrix4fv(L.mvp, false, mul(vp, model)); gl.uniformMatrix4fv(L.model, false, model);
      const v = this.values[o.id];
      gl.uniform3fv(L.color, hexRgb((v && v.color) || o.color || DEFAULT_COLOR[o.type], [0.5, 0.55, 0.6]));
      gl.uniform1f(L.alpha, o.opacity === undefined ? 1 : o.opacity); gl.uniform1f(L.lit, 1); gl.uniform1f(L.hi, this.selected === o.id ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    };
    gl.disable(gl.BLEND); gl.depthMask(true); opaque.forEach(drawOne);
    if (clear.length) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); clear.forEach(drawOne); gl.depthMask(true); gl.disable(gl.BLEND); }
    this.placeLabels();
  }

  // Screen position (CSS pixels) of a point, or null behind the camera.
  project(p: V3): { x: number; y: number } | null {
    const m = mul(this.proj, this.view);
    const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]; const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    if (w <= 0.01) return null;
    return { x: ((x / w) * 0.5 + 0.5) * this.canvas.clientWidth, y: (1 - ((y / w) * 0.5 + 0.5)) * this.canvas.clientHeight };
  }

  private placeLabels() {
    const keep = new Set<string>();
    (this.content.objects || []).forEach((o) => {
      const v = this.values[o.id];
      const text = o.type === 'label' ? (o.text || o.name || '') + (v ? ' ' + valueText(o, v) : '') : o.showValue || (v && o.bind) ? (o.name ? o.name + ': ' : '') + valueText(o, v) : '';
      if (!text) return;
      const s = sizeOf(o);
      const pt = this.project([o.x || 0, (o.y || 0) + (o.type === 'label' ? 0 : s[1]) + 0.3, o.z || 0]);
      keep.add(o.id);
      let el = this.labels[o.id];
      if (!el) { el = document.createElement('div'); el.className = 'scene-label'; el.dataset.id = o.id; this.overlay.appendChild(el); this.labels[o.id] = el; }
      el.textContent = text;
      el.classList.toggle('error', !!(v && v.error)); if (v && v.error) el.title = v.error;
      el.classList.toggle('sel', this.selected === o.id);
      if (!pt) { el.style.display = 'none'; return; }
      el.style.display = ''; el.style.transform = 'translate(-50%, -100%) translate(' + Math.round(pt.x) + 'px,' + Math.round(pt.y) + 'px)';
    });
    Object.keys(this.labels).forEach((id) => { if (!keep.has(id)) { this.labels[id].remove(); delete this.labels[id]; } });
  }

  // ---- picking: the ray under a point, against each object's box (in the object's own space)
  private ray(cx: number, cy: number): { o: V3; d: V3 } {
    const w = this.canvas.clientWidth; const h = this.canvas.clientHeight;
    const nx = (cx / w) * 2 - 1; const ny = 1 - (cy / h) * 2;
    const eye = this.eye(); const c = this.camera;
    const fwd = norm(sub(c.target, eye)); const right = norm(cross(fwd, [0, 1, 0])); const up = cross(right, fwd);
    const t = Math.tan(Math.PI / 8); const a = w / h;
    return { o: eye, d: norm([fwd[0] + right[0] * nx * t * a + up[0] * ny * t, fwd[1] + right[1] * nx * t * a + up[1] * ny * t, fwd[2] + right[2] * nx * t * a + up[2] * ny * t]) };
  }
  pick(cx: number, cy: number): string | null {
    const r = this.ray(cx, cy);
    let best: { id: string; t: number } | null = null;
    (this.content.objects || []).forEach((o) => {
      if (o.type === 'label') return;
      const s = sizeOf(o); const cs = Math.cos(-(o.rotY || 0)); const sn = Math.sin(-(o.rotY || 0));
      const rel = sub(r.o, [o.x || 0, (o.y || 0) + s[1] / 2, o.z || 0]);
      const ro: V3 = [(cs * rel[0] + sn * rel[2]) / s[0], rel[1] / s[1], (-sn * rel[0] + cs * rel[2]) / s[2]];
      const rd: V3 = [(cs * r.d[0] + sn * r.d[2]) / s[0], r.d[1] / s[1], (-sn * r.d[0] + cs * r.d[2]) / s[2]];
      let t0 = -Infinity; let t1 = Infinity;
      for (let i = 0; i < 3; i++) {
        if (Math.abs(rd[i]) < 1e-9) { if (ro[i] < -0.5 || ro[i] > 0.5) return; continue; }
        let a = (-0.5 - ro[i]) / rd[i]; let b = (0.5 - ro[i]) / rd[i]; if (a > b) { const x = a; a = b; b = x; }
        t0 = Math.max(t0, a); t1 = Math.min(t1, b); if (t0 > t1) return;
      }
      if (t1 < 0) return;
      const t = t0 > 0 ? t0 : t1;
      // A floor yields to anything standing on it.
      const rank = o.type === 'floor' ? t + 1e6 : t;
      if (!best || rank < best.t) best = { id: o.id, t: rank };
    });
    return best ? (best as { id: string }).id : null;
  }
  private floorPoint(cx: number, cy: number, y: number): V3 | null {
    const r = this.ray(cx, cy); if (Math.abs(r.d[1]) < 1e-6) return null;
    const t = (y - r.o[1]) / r.d[1]; if (t < 0) return null;
    return [r.o[0] + r.d[0] * t, y, r.o[2] + r.d[2] * t];
  }

  private local(e: PointerEvent | WheelEvent) { const b = this.canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; }
  private down = (e: PointerEvent) => {
    try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* not an active pointer (pen lifted, synthetic event) */ }
    const p = this.local(e); this.pointers.set(e.pointerId, p);
    if (this.pointers.size === 2) { const [a, b] = Array.from(this.pointers.values()); this.drag = { x: p.x, y: p.y, mode: 'orbit', moved: true, pinch: Math.hypot(a.x - b.x, a.y - b.y) }; return; }
    const hit = this.opts.onMove && this.selected ? this.pick(p.x, p.y) : null;
    this.drag = { x: p.x, y: p.y, mode: hit && hit === this.selected ? 'move' : e.button === 2 || e.shiftKey ? 'pan' : 'orbit', moved: false, id: hit || undefined };
  };
  private move = (e: PointerEvent) => {
    const p = this.local(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
    const d = this.drag; if (!d) return;
    if (d.pinch && this.pointers.size === 2) { const [a, b] = Array.from(this.pointers.values()); const n = Math.hypot(a.x - b.x, a.y - b.y); if (n > 0) this.setCamera({ distance: Math.max(1, Math.min(2000, this.camera.distance * d.pinch / n)) }); d.pinch = n; return; }
    const dx = p.x - d.x; const dy = p.y - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    if (d.mode === 'move' && d.id) {
      const o = (this.content.objects || []).find((x) => x.id === d.id);
      const f = o ? this.floorPoint(p.x, p.y, o.y || 0) : null;
      if (o && f && this.opts.onMove) { const sn = this.opts.snap || 0.5; const x = Math.round(f[0] / sn) * sn; const z = Math.round(f[2] / sn) * sn; o.x = x; o.z = z; this.redraw(); this.opts.onMove(o.id, x, z); }
      return;
    }
    if (d.mode === 'pan') {
      const c = this.camera; const k = c.distance / Math.max(200, this.canvas.clientHeight);
      const right: V3 = [Math.cos(c.yaw), 0, -Math.sin(c.yaw)]; const fwd: V3 = [-Math.sin(c.yaw), 0, -Math.cos(c.yaw)];
      this.setCamera({ target: [c.target[0] - right[0] * dx * k + fwd[0] * dy * k, c.target[1], c.target[2] - right[2] * dx * k + fwd[2] * dy * k] });
    } else {
      this.setCamera({ yaw: this.camera.yaw - dx * 0.008, pitch: Math.max(0.05, Math.min(1.5, this.camera.pitch + dy * 0.006)) });
    }
    d.x = p.x; d.y = p.y;
  };
  private up = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    const d = this.drag; this.drag = null;
    if (!d) return;
    if (!d.moved && this.opts.onPick) { const p = this.local(e); const id = this.pick(p.x, p.y); this.selected = id; this.redraw(); this.opts.onPick(id); }
    else if (d.moved && this.opts.onCamera && d.mode !== 'move') this.opts.onCamera(this.camera);
  };
  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    this.setCamera({ distance: Math.max(1, Math.min(2000, this.camera.distance * (e.deltaY > 0 ? 1.12 : 1 / 1.12))) });
    if (this.opts.onCamera) this.opts.onCamera(this.camera);
  };

  dispose() {
    if (this.ro) this.ro.disconnect();
    if (this.frame > 0) cancelAnimationFrame(this.frame); else if (this.frame < 0) clearTimeout(-this.frame);
    this.frame = 0;
    Object.keys(this.labels).forEach((id) => this.labels[id].remove());
    const ext = this.gl && this.gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext();
  }
}

export const SCENE_CSS = '.scene-host{position:relative;overflow:hidden;min-height:240px}.scene-host canvas{display:block;width:100%;height:100%;touch-action:none;cursor:grab}' +
  '.scene-overlay{position:absolute;inset:0;pointer-events:none}.scene-label{position:absolute;left:0;top:0;white-space:nowrap;font:12px/1.3 "Segoe UI",Arial,sans-serif;background:rgba(18,28,44,.82);color:#fff;padding:2px 7px;border-radius:4px}' +
  '.scene-label.sel{background:#d98a00}.scene-label.error{background:#b3261e}';
