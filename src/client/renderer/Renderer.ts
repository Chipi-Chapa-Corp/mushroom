import { sampleSurfaceY, type GeologyProfile } from '../../shared/geology';
import { clamp, lerp } from '../../shared/noise';
import {
  GRID_H,
  GRID_W,
  type SkyAstronomy,
  type WorldState,
} from '../../shared/types';
import type { WeatherParticleSystem } from '../droplets';
import type { MeadowGrass } from '../grass';
import { BAKE_H, BAKE_W, bakeGeologyTextures, SURFACE_LUT_W } from './geologyBaker';
import {
  createDataTextureRGBA8,
  createProgram,
  createRenderTarget,
  destroyRenderTarget,
  FULLSCREEN_VERT,
  type RenderTarget,
} from './glUtils';
import { MUSHROOM_FRAG } from './shaders/mushroomFrag.glsl';
import { MYCELIUM_FRAG, MYCELIUM_VERT } from './shaders/myceliumShader';
import {
  GRASS_FRAG,
  GRASS_VERT,
  WEATHER_FRAG,
  WEATHER_VERT,
} from './shaders/overlayShader';
import {
  BLOOM_EXTRACT_FRAG,
  BLUR_FRAG,
  COMPOSITE_FRAG,
} from './shaders/postFrag.glsl';
import { SCENE_FRAG } from './shaders/sceneFrag.glsl';
import { WORM_FRAG, WORM_VERT } from './shaders/wormShader';

const MAX_MYCELIUM_SEGMENTS = 3000;
const MAX_WORM_SEGMENTS = 128;
const MAX_GRASS_BLADES = 460;
const MAX_WEATHER_PARTICLES = 600;

export interface CameraView {
  centerXMm: number;
  centerYMm: number;
  viewWidthMm: number;
  viewHeightMm: number;
}

export interface WobbleVisual {
  angle: number;
  squash: number;
}

export interface CursorVisual {
  worldX: number;
  worldY: number;
  active: boolean;
}

export class TerrariumRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly useHalfFloat: boolean;

  private readonly emptyVao: WebGLVertexArrayObject;
  private readonly sceneProg: WebGLProgram;
  private readonly mushroomProg: WebGLProgram;
  private readonly myceliumProg: WebGLProgram;
  private readonly wormProg: WebGLProgram;
  private readonly grassProg: WebGLProgram;
  private readonly weatherProg: WebGLProgram;
  private readonly bloomExtractProg: WebGLProgram;
  private readonly blurProg: WebGLProgram;
  private readonly compositeProg: WebGLProgram;

  private readonly geoTex: WebGLTexture;
  private readonly rockNormTex: WebGLTexture;
  private readonly surfaceTex: WebGLTexture;
  private readonly dynamicTex: WebGLTexture;
  private readonly dynamicUploadBuf = new Uint8Array(GRID_W * GRID_H * 4);

  private readonly myceliumVao: WebGLVertexArrayObject;
  private readonly myceliumInstBuf: WebGLBuffer;
  private readonly myceliumData = new Float32Array(MAX_MYCELIUM_SEGMENTS * 12);
  private myceliumCount = 0;

  private readonly wormVao: WebGLVertexArrayObject;
  private readonly wormInstBuf: WebGLBuffer;
  private readonly wormData = new Float32Array(MAX_WORM_SEGMENTS * 9);
  private wormCount = 0;

  private readonly grassVao: WebGLVertexArrayObject;
  private readonly grassInstBuf: WebGLBuffer;
  private readonly grassData = new Float32Array(MAX_GRASS_BLADES * 8);
  private grassVertCount = 0;

  private readonly weatherVao: WebGLVertexArrayObject;
  private readonly weatherInstBuf: WebGLBuffer;
  private readonly weatherData = new Float32Array(MAX_WEATHER_PARTICLES * 8);

  private sceneRt: RenderTarget | null = null;
  private bloomRtA: RenderTarget | null = null;
  private bloomRtB: RenderTarget | null = null;

  private readonly dropletUniformBuf = new Float32Array(24 * 4);
  private readonly surfaceAtZeroMm: number;
  private readonly seed: number;

  constructor(canvas: HTMLCanvasElement, geology: GeologyProfile) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('WebGL2 is required for this live terrarium');
    }
    this.gl = gl;
    this.useHalfFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));
    this.seed = geology.seed;
    this.surfaceAtZeroMm = sampleSurfaceY(0, geology.seed);

    const emptyVao = gl.createVertexArray();
    if (!emptyVao) throw new Error('Failed to create VAO');
    this.emptyVao = emptyVao;

    this.sceneProg = createProgram(gl, FULLSCREEN_VERT, SCENE_FRAG);
    this.mushroomProg = createProgram(gl, FULLSCREEN_VERT, MUSHROOM_FRAG);
    this.myceliumProg = createProgram(gl, MYCELIUM_VERT, MYCELIUM_FRAG);
    this.wormProg = createProgram(gl, WORM_VERT, WORM_FRAG);
    this.grassProg = createProgram(gl, GRASS_VERT, GRASS_FRAG);
    this.weatherProg = createProgram(gl, WEATHER_VERT, WEATHER_FRAG);
    this.bloomExtractProg = createProgram(gl, FULLSCREEN_VERT, BLOOM_EXTRACT_FRAG);
    this.blurProg = createProgram(gl, FULLSCREEN_VERT, BLUR_FRAG);
    this.compositeProg = createProgram(gl, FULLSCREEN_VERT, COMPOSITE_FRAG);

    const baked = bakeGeologyTextures(geology);
    this.geoTex = createDataTextureRGBA8(gl, BAKE_W, BAKE_H, baked.geoRgba, gl.LINEAR);
    this.rockNormTex = createDataTextureRGBA8(gl, BAKE_W, BAKE_H, baked.rockNormRgba, gl.LINEAR);
    this.surfaceTex = createDataTextureRGBA8(gl, SURFACE_LUT_W, 1, baked.surfaceRgba, gl.LINEAR);
    this.dynamicTex = createDataTextureRGBA8(gl, GRID_W, GRID_H, null, gl.LINEAR);

    const myc = this.initMyceliumBuffers();
    this.myceliumVao = myc.vao;
    this.myceliumInstBuf = myc.instBuf;

    const wrm = this.initWormBuffers();
    this.wormVao = wrm.vao;
    this.wormInstBuf = wrm.instBuf;

    const grs = this.initGrassBuffers();
    this.grassVao = grs.vao;
    this.grassInstBuf = grs.instBuf;
    this.grassVertCount = grs.vertCount;

    const wth = this.initWeatherBuffers();
    this.weatherVao = wth.vao;
    this.weatherInstBuf = wth.instBuf;
  }

  private initMyceliumBuffers(): { vao: WebGLVertexArrayObject; instBuf: WebGLBuffer } {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);

    const quad = new Float32Array([-1, 0, 1, 0, -1, 1, 1, 0, 1, 1, -1, 1]);
    const quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const instBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.myceliumData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 12 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);

    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 32);
    gl.vertexAttribDivisor(3, 1);

    gl.bindVertexArray(null);
    return { vao, instBuf };
  }

  private initWormBuffers(): { vao: WebGLVertexArrayObject; instBuf: WebGLBuffer } {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);

    const quad = new Float32Array([-1, 0, 1, 0, -1, 1, 1, 0, 1, 1, -1, 1]);
    const quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const instBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.wormData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 9 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);

    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 32);
    gl.vertexAttribDivisor(3, 1);

    gl.bindVertexArray(null);
    return { vao, instBuf };
  }

  private initGrassBuffers(): {
    vao: WebGLVertexArrayObject;
    instBuf: WebGLBuffer;
    vertCount: number;
  } {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);

    // 7-segment curved grass blade strip (14 triangles)
    const segs = 7;
    const verts: number[] = [];
    for (let i = 0; i < segs; i++) {
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      verts.push(-1, t0, 1, t0, -1, t1, 1, t0, 1, t1, -1, t1);
    }

    const meshBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, meshBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const instBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.grassData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 8 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);

    gl.bindVertexArray(null);
    return { vao, instBuf, vertCount: verts.length / 2 };
  }

  private initWeatherBuffers(): { vao: WebGLVertexArrayObject; instBuf: WebGLBuffer } {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);

    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, -1, 1, 1, -1, 1]);
    const quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const instBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.weatherData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 8 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);

    gl.bindVertexArray(null);
    return { vao, instBuf };
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (this.sceneRt && this.sceneRt.width === w && this.sceneRt.height === h) return;

    destroyRenderTarget(this.gl, this.sceneRt);
    destroyRenderTarget(this.gl, this.bloomRtA);
    destroyRenderTarget(this.gl, this.bloomRtB);

    this.sceneRt = createRenderTarget(this.gl, w, h, this.useHalfFloat);
    const bw = Math.max(1, Math.floor(w / 2));
    const bh = Math.max(1, Math.floor(h / 2));
    this.bloomRtA = createRenderTarget(this.gl, bw, bh, this.useHalfFloat);
    this.bloomRtB = createRenderTarget(this.gl, bw, bh, this.useHalfFloat);
  }

  uploadWorldState(state: WorldState): void {
    const gl = this.gl;

    // 1. Dynamic hydrology + fertilizer + burrow + rootDepletion texture
    const count = GRID_W * GRID_H;
    const buf = this.dynamicUploadBuf;
    for (let i = 0; i < count; i++) {
      const off = i * 4;
      buf[off] = Math.round(clamp(state.moisture[i]!, 0, 1) * 255);
      buf[off + 1] = Math.round(clamp(state.fertilizer[i]!, 0, 1) * 255);
      buf[off + 2] = Math.round(clamp(state.burrow[i]!, 0, 1) * 255);
      buf[off + 3] = Math.round(clamp(state.rootDepletion[i]!, 0, 1) * 255);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.dynamicTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GRID_W, GRID_H, gl.RGBA, gl.UNSIGNED_BYTE, buf);

    // 2. Mycelium segment instances (draw decaying first, then alive so live cords layer crisply on top)
    const nodeById = new Map<number, (typeof state.nodes)[number]>();
    for (let i = 0; i < state.nodes.length; i++) {
      const n = state.nodes[i]!;
      nodeById.set(n.id, n);
    }

    let segIdx = 0;
    for (let pass = 0; pass < 2; pass++) {
      const wantAlive = pass === 1;
      for (let i = 0; i < state.nodes.length; i++) {
        if (segIdx >= MAX_MYCELIUM_SEGMENTS) break;
        const n = state.nodes[i]!;
        if (n.alive !== wantAlive || n.parentId < 0) continue;
        const p = nodeById.get(n.parentId);
        if (!p) continue;
        // If parent is alive while child was chewed/severed, show a tiny bitten gap!
        const gapFrac = p.alive && !n.alive ? 0.28 : 0;
        const x0 = lerp(p.x, n.x, gapFrac);
        const y0 = lerp(p.y, n.y, gapFrac);

        const off = segIdx * 12;
        this.myceliumData[off] = x0;
        this.myceliumData[off + 1] = y0;
        this.myceliumData[off + 2] = n.x;
        this.myceliumData[off + 3] = n.y;
        this.myceliumData[off + 4] = p.radius;
        this.myceliumData[off + 5] = n.radius;
        this.myceliumData[off + 6] = n.alive ? 1 : 0;
        this.myceliumData[off + 7] = n.decayProgress;
        this.myceliumData[off + 8] = n.waterFlow;
        this.myceliumData[off + 9] = p.cumulativeLength;
        this.myceliumData[off + 10] = n.cumulativeLength;
        this.myceliumData[off + 11] = n.isTip ? 1 : 0;
        segIdx++;
      }
    }
    this.myceliumCount = segIdx;
    if (segIdx > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.myceliumInstBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.myceliumData.subarray(0, segIdx * 12));
    }

    // 3. Worm segment instances
    let wSeg = 0;
    for (let wi = 0; wi < state.worms.length; wi++) {
      const w = state.worms[wi]!;
      const pts = w.points;
      const denom = Math.max(1, pts.length - 1);
      for (let pi = 0; pi < pts.length - 1; pi++) {
        if (wSeg >= MAX_WORM_SEGMENTS) break;
        const a = pts[pi]!;
        const b = pts[pi + 1]!;
        const off = wSeg * 9;
        this.wormData[off] = a.x;
        this.wormData[off + 1] = a.y;
        this.wormData[off + 2] = b.x;
        this.wormData[off + 3] = b.y;
        this.wormData[off + 4] = w.radiusMm;
        this.wormData[off + 5] = w.radiusMm;
        this.wormData[off + 6] = pi / denom;
        this.wormData[off + 7] = (pi + 1) / denom;
        this.wormData[off + 8] = w.phase;
        wSeg++;
      }
    }
    this.wormCount = wSeg;
    if (wSeg > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.wormInstBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.wormData.subarray(0, wSeg * 9));
    }
  }

  render(
    state: WorldState,
    astro: SkyAstronomy,
    camera: CameraView,
    grass: MeadowGrass,
    particles: WeatherParticleSystem,
    wobble: WobbleVisual,
    cursor: CursorVisual,
    timeSec: number,
  ): void {
    const gl = this.gl;
    if (!this.sceneRt || !this.bloomRtA || !this.bloomRtB) return;

    const w = this.sceneRt.width;
    const h = this.sceneRt.height;

    // Shared real Czech lighting vectors
    const day = astro.daylight;
    const twi = astro.twilight;
    const activeLightX = day > 0.15 ? astro.sunX : astro.moonX;
    const activeLightY = day > 0.15 ? Math.max(0.25, astro.sunY) : Math.max(0.32, astro.moonY);
    const ldx = (activeLightX - 0.5) * 1.4;
    const ldy = 0.45 + activeLightY * 0.9;
    const ldz = 0.65;
    const lLen = Math.hypot(ldx, ldy, ldz);
    const keyDir: [number, number, number] = [ldx / lLen, ldy / lLen, ldz / lLen];

    const nightMoonBoost = 0.45 + 0.55 * astro.moonIllumination;
    const rainAtten = 1 - clamp(state.weather.rainIntensityMmH * 0.08, 0, 0.38);

    const keyR = lerp(0.42 * nightMoonBoost, lerp(1.22, 1.38, twi), day) * rainAtten;
    const keyG = lerp(0.50 * nightMoonBoost, lerp(1.15, 0.72, twi), day) * rainAtten;
    const keyB = lerp(0.68 * nightMoonBoost, lerp(1.02, 0.40, twi), day) * rainAtten;

    const ambR = lerp(0.14, lerp(0.32, 0.24, twi), day);
    const ambG = lerp(0.18, lerp(0.38, 0.21, twi), day);
    const ambB = lerp(0.26, lerp(0.46, 0.30, twi), day);

    // ===== PASS 1: FULL-SCREEN SKY, FOREST BOKEH & SOIL CROSS-SECTION -> HDR SCENE FBO =====
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneRt.fbo);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);

    gl.useProgram(this.sceneProg);
    gl.bindVertexArray(this.emptyVao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.geoTex);
    gl.uniform1i(gl.getUniformLocation(this.sceneProg, 'uGeologyTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.rockNormTex);
    gl.uniform1i(gl.getUniformLocation(this.sceneProg, 'uRockNormTex'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.surfaceTex);
    gl.uniform1i(gl.getUniformLocation(this.sceneProg, 'uSurfaceTex'), 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.dynamicTex);
    gl.uniform1i(gl.getUniformLocation(this.sceneProg, 'uDynamicTex'), 3);

    gl.uniform2f(gl.getUniformLocation(this.sceneProg, 'uResolution'), w, h);
    gl.uniform2f(gl.getUniformLocation(this.sceneProg, 'uCameraCenterMm'), camera.centerXMm, camera.centerYMm);
    gl.uniform2f(gl.getUniformLocation(this.sceneProg, 'uViewSizeMm'), camera.viewWidthMm, camera.viewHeightMm);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uTime'), timeSec);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uSeed'), this.seed);

    gl.uniform2f(gl.getUniformLocation(this.sceneProg, 'uSunSkyPos'), astro.sunX, astro.sunY);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uSunAltDeg'), astro.sunAltitudeDeg);
    gl.uniform2f(gl.getUniformLocation(this.sceneProg, 'uMoonSkyPos'), astro.moonX, astro.moonY);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uMoonAltDeg'), astro.moonAltitudeDeg);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uMoonPhase'), astro.moonPhase);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uMoonIllum'), astro.moonIllumination);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uDaylight'), day);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uTwilight'), twi);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uCloudCover'), state.weather.cloudCover);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uRainIntensity'), state.weather.raining ? state.weather.rainIntensityMmH : 0);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uWindSpeed'), state.weather.windSpeedMs);
    gl.uniform2f(gl.getUniformLocation(this.sceneProg, 'uCursorWorldMm'), cursor.worldX, cursor.worldY);
    gl.uniform1f(gl.getUniformLocation(this.sceneProg, 'uCursorActive'), cursor.active ? 1 : 0);

    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Enable alpha blending for layered scene passes
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const viewTopMm = camera.centerYMm - camera.viewHeightMm * 0.5;
    const viewBotMm = camera.centerYMm + camera.viewHeightMm * 0.5;
    const aboveGroundVisible = viewTopMm < 45;

    // ===== PASS 2: BACKGROUND GRASS LAYER (BEHIND MUSHROOM) =====
    if (aboveGroundVisible) {
      this.drawGrassLayer(grass, 0, camera, day, twi, [keyR, keyG, keyB], state.weather.raining ? state.weather.rainIntensityMmH : 0);
    }

    // ===== PASS 3: 3D RAYMARCHED LIGHT MUSHROOM WITH SUBSURFACE SCATTERING & CAP DROPLETS =====
    const m = state.mushroom;
    if (aboveGroundVisible && m.heightMm >= 0.35 && m.capRadiusMm >= 0.35) {
      gl.useProgram(this.mushroomProg);
      gl.bindVertexArray(this.emptyVao);

      gl.uniform2f(gl.getUniformLocation(this.mushroomProg, 'uCameraCenterMm'), camera.centerXMm, camera.centerYMm);
      gl.uniform2f(gl.getUniformLocation(this.mushroomProg, 'uViewSizeMm'), camera.viewWidthMm, camera.viewHeightMm);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uTime'), timeSec);
      gl.uniform2f(gl.getUniformLocation(this.mushroomProg, 'uBasePosMm'), 0, this.surfaceAtZeroMm + 4.5);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uHeightMm'), m.heightMm);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uCapRadiusMm'), m.capRadiusMm);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uCapOpenness'), m.capOpenness);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uStipeRadiusMm'), m.stipeRadiusMm);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uVeilTear'), m.veilTear);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uGillExposure'), m.gillExposure);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uStipeCurve'), m.stipeCurve);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uTurgor'), m.turgorMpa);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uWobbleAngle'), wobble.angle);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uWobbleSquash'), wobble.squash);

      const dCount = Math.min(24, m.droplets.length);
      this.dropletUniformBuf.fill(0);
      for (let i = 0; i < dCount; i++) {
        const dr = m.droplets[i]!;
        this.dropletUniformBuf[i * 4] = dr.u;
        this.dropletUniformBuf[i * 4 + 1] = dr.v;
        this.dropletUniformBuf[i * 4 + 2] = dr.radiusMm;
        this.dropletUniformBuf[i * 4 + 3] = 1;
      }
      gl.uniform1i(gl.getUniformLocation(this.mushroomProg, 'uDropletCount'), dCount);
      gl.uniform4fv(gl.getUniformLocation(this.mushroomProg, 'uDroplets[0]'), this.dropletUniformBuf);

      gl.uniform3f(gl.getUniformLocation(this.mushroomProg, 'uKeyLightDir'), keyDir[0], keyDir[1], keyDir[2]);
      gl.uniform3f(gl.getUniformLocation(this.mushroomProg, 'uKeyLightCol'), keyR, keyG, keyB);
      gl.uniform3f(gl.getUniformLocation(this.mushroomProg, 'uAmbientCol'), ambR, ambG, ambB);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uDaylight'), day);
      gl.uniform1f(gl.getUniformLocation(this.mushroomProg, 'uRainIntensity'), state.weather.raining ? state.weather.rainIntensityMmH : 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // ===== PASS 4: UNDERGROUND MYCELIUM / ROOT NETWORK =====
    if (this.myceliumCount > 0 && viewBotMm > -15) {
      gl.useProgram(this.myceliumProg);
      gl.bindVertexArray(this.myceliumVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.surfaceTex);
      gl.uniform1i(gl.getUniformLocation(this.myceliumProg, 'uSurfaceTex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.myceliumProg, 'uCameraCenterMm'), camera.centerXMm, camera.centerYMm);
      gl.uniform2f(gl.getUniformLocation(this.myceliumProg, 'uViewSizeMm'), camera.viewWidthMm, camera.viewHeightMm);
      gl.uniform1f(gl.getUniformLocation(this.myceliumProg, 'uTime'), timeSec);
      gl.uniform1f(gl.getUniformLocation(this.myceliumProg, 'uDaylight'), day);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.myceliumCount);
    }

    // ===== PASS 5: EARTHWORMS =====
    if (this.wormCount > 0 && viewBotMm > 0) {
      gl.useProgram(this.wormProg);
      gl.bindVertexArray(this.wormVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.surfaceTex);
      gl.uniform1i(gl.getUniformLocation(this.wormProg, 'uSurfaceTex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.wormProg, 'uCameraCenterMm'), camera.centerXMm, camera.centerYMm);
      gl.uniform2f(gl.getUniformLocation(this.wormProg, 'uViewSizeMm'), camera.viewWidthMm, camera.viewHeightMm);
      gl.uniform1f(gl.getUniformLocation(this.wormProg, 'uDaylight'), day);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.wormCount);
    }

    // ===== PASS 6: FOREGROUND GRASS + RAIN + FALLING DROPLETS + SOIL CRUMBS =====
    if (aboveGroundVisible) {
      this.drawGrassLayer(grass, 1, camera, day, twi, [keyR, keyG, keyB], state.weather.raining ? state.weather.rainIntensityMmH : 0);
    }
    this.drawWeatherParticles(particles, camera, day, aboveGroundVisible);

    // ===== PASS 7: BLOOM + FILMIC ACES COMPOSITE -> SCREEN =====
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.emptyVao);

    // 7a. Extract bright bloom highlights
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomRtA.fbo);
    gl.viewport(0, 0, this.bloomRtA.width, this.bloomRtA.height);
    gl.useProgram(this.bloomExtractProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneRt.tex);
    gl.uniform1i(gl.getUniformLocation(this.bloomExtractProg, 'uSceneTex'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 7b. Horizontal Gaussian blur
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomRtB.fbo);
    gl.useProgram(this.blurProg);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomRtA.tex);
    gl.uniform1i(gl.getUniformLocation(this.blurProg, 'uTex'), 0);
    gl.uniform2f(gl.getUniformLocation(this.blurProg, 'uDir'), 1.8, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 7c. Vertical Gaussian blur
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomRtA.fbo);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomRtB.tex);
    gl.uniform2f(gl.getUniformLocation(this.blurProg, 'uDir'), 0, 1.8);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 7d. Final filmic ACES tone-mapped composite to canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.compositeProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneRt.tex);
    gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uSceneTex'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomRtA.tex);
    gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uBloomTex'), 1);
    gl.uniform1f(gl.getUniformLocation(this.compositeProg, 'uTime'), timeSec);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private drawGrassLayer(
    grass: MeadowGrass,
    layer: 0 | 1,
    camera: CameraView,
    day: number,
    twi: number,
    keyCol: [number, number, number],
    rainIntensity: number,
  ): void {
    const gl = this.gl;
    let count = 0;
    for (let i = 0; i < grass.blades.length; i++) {
      const b = grass.blades[i]!;
      if (b.layer !== layer) continue;
      if (count >= MAX_GRASS_BLADES) break;
      const off = count * 8;
      this.grassData[off] = b.x;
      this.grassData[off + 1] = b.y;
      this.grassData[off + 2] = b.height;
      this.grassData[off + 3] = b.width;
      this.grassData[off + 4] = b.angle;
      this.grassData[off + 5] = b.hueShift;
      this.grassData[off + 6] = b.shade;
      this.grassData[off + 7] = b.layer;
      count++;
    }
    if (count === 0) return;

    gl.useProgram(this.grassProg);
    gl.bindVertexArray(this.grassVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.grassInstBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.grassData.subarray(0, count * 8));

    gl.uniform2f(gl.getUniformLocation(this.grassProg, 'uCameraCenterMm'), camera.centerXMm, camera.centerYMm);
    gl.uniform2f(gl.getUniformLocation(this.grassProg, 'uViewSizeMm'), camera.viewWidthMm, camera.viewHeightMm);
    gl.uniform1f(gl.getUniformLocation(this.grassProg, 'uDaylight'), day);
    gl.uniform1f(gl.getUniformLocation(this.grassProg, 'uTwilight'), twi);
    gl.uniform3f(gl.getUniformLocation(this.grassProg, 'uKeyLightCol'), keyCol[0], keyCol[1], keyCol[2]);
    gl.uniform1f(gl.getUniformLocation(this.grassProg, 'uRainIntensity'), rainIntensity);

    gl.drawArraysInstanced(gl.TRIANGLES, 0, this.grassVertCount, count);
  }

  private drawWeatherParticles(
    particles: WeatherParticleSystem,
    camera: CameraView,
    day: number,
    includeSurface: boolean,
  ): void {
    const gl = this.gl;
    let count = 0;

    if (includeSurface) {
      for (let i = 0; i < particles.rainDrops.length && count < MAX_WEATHER_PARTICLES; i++) {
        const r = particles.rainDrops[i]!;
        const spd = Math.hypot(r.vx, r.vy) || 1;
        const off = count * 8;
        this.weatherData[off] = r.x;
        this.weatherData[off + 1] = r.y;
        this.weatherData[off + 2] = r.x - (r.vx / spd) * r.length;
        this.weatherData[off + 3] = r.y - (r.vy / spd) * r.length;
        this.weatherData[off + 4] = 0.42 + r.depth * 0.35;
        this.weatherData[off + 5] = r.alpha;
        this.weatherData[off + 6] = 0;
        this.weatherData[off + 7] = 0;
        count++;
      }

      for (let i = 0; i < particles.fallingDroplets.length && count < MAX_WEATHER_PARTICLES; i++) {
        const d = particles.fallingDroplets[i]!;
        const off = count * 8;
        this.weatherData[off] = d.x;
        this.weatherData[off + 1] = d.y;
        this.weatherData[off + 2] = d.x + d.vx * 0.04;
        this.weatherData[off + 3] = d.y + d.vy * 0.04;
        this.weatherData[off + 4] = d.radius;
        this.weatherData[off + 5] = d.alpha;
        this.weatherData[off + 6] = 1;
        this.weatherData[off + 7] = 0;
        count++;
      }

      for (let i = 0; i < particles.splashes.length && count < MAX_WEATHER_PARTICLES; i++) {
        const s = particles.splashes[i]!;
        const fade = 1 - s.life / s.maxLife;
        const off = count * 8;
        this.weatherData[off] = s.x;
        this.weatherData[off + 1] = s.y;
        this.weatherData[off + 2] = s.x + s.vx * 0.02;
        this.weatherData[off + 3] = s.y + s.vy * 0.02;
        this.weatherData[off + 4] = s.radius;
        this.weatherData[off + 5] = fade * 0.72;
        this.weatherData[off + 6] = 2;
        this.weatherData[off + 7] = 0;
        count++;
      }
    }

    for (let i = 0; i < particles.soilCrumbs.length && count < MAX_WEATHER_PARTICLES; i++) {
      const c = particles.soilCrumbs[i]!;
      const fade = 1 - c.life / c.maxLife;
      const off = count * 8;
      this.weatherData[off] = c.x;
      this.weatherData[off + 1] = c.y;
      this.weatherData[off + 2] = c.x;
      this.weatherData[off + 3] = c.y;
      this.weatherData[off + 4] = c.radius;
      this.weatherData[off + 5] = fade * 0.9;
      this.weatherData[off + 6] = 3;
      this.weatherData[off + 7] = c.tone;
      count++;
    }

    if (count === 0) return;

    gl.useProgram(this.weatherProg);
    gl.bindVertexArray(this.weatherVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.weatherInstBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.weatherData.subarray(0, count * 8));

    gl.uniform2f(gl.getUniformLocation(this.weatherProg, 'uCameraCenterMm'), camera.centerXMm, camera.centerYMm);
    gl.uniform2f(gl.getUniformLocation(this.weatherProg, 'uViewSizeMm'), camera.viewWidthMm, camera.viewHeightMm);
    gl.uniform1f(gl.getUniformLocation(this.weatherProg, 'uDaylight'), day);

    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
  }
}
