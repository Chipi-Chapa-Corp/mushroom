import './styles.css';
import { computePragueAstronomy } from '../shared/astronomy';
import {
  generateGeology,
  queryRockCollision,
  sampleSurfaceY,
  worldToGrid,
  type GeologyProfile,
} from '../shared/geology';
import { computeWorldMetrics } from '../shared/metrics';
import { clamp } from '../shared/noise';
import {
  advanceWorldFast,
  createInitialWorld,
  DEFAULT_WORLD_SEED,
  deserializeWorld,
  shakeMushroom,
  stepWorld,
} from '../shared/simulation';
import {
  applyWorldDelta,
  parseSyncHeader,
  type WsClientMessage,
  type WsServerMessage,
} from '../shared/sync';
import {
  SoilMaterial,
  WORLD_DEPTH_MM,
  WORLD_HALF_WIDTH_MM,
  WORLD_WIDTH_MM,
  type SerializedWorldState,
  type WorldState,
} from '../shared/types';
import { TerrariumAudio } from './audio';
import { WeatherParticleSystem } from './droplets';
import { MeadowGrass } from './grass';
import { InfoPanel } from './infoPanel';
import { TerrariumRenderer, type CameraView } from './renderer/Renderer';

const SKY_TOP_MM = -215;

interface PreviewConfig {
  enabled: boolean;
  simDays: number;
  rainMmH: number | null;
  timeOverrideMs: number | null;
  scrollMm: number | null;
  spawnWorm: boolean;
}

function parsePreviewConfig(): PreviewConfig {
  const isLocalPreviewAllowed =
    import.meta.env.DEV ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname === 'localhost';
  if (!isLocalPreviewAllowed) {
    return {
      enabled: false,
      simDays: 0,
      rainMmH: null,
      timeOverrideMs: null,
      scrollMm: null,
      spawnWorm: false,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const simDaysRaw = params.get('__simDays');
  const rainRaw = params.get('__rain');
  const timeRaw = params.get('__time');
  const scrollRaw = params.get('__scroll');
  const wormRaw = params.get('__worm');
  const enabled = simDaysRaw !== null || rainRaw !== null || timeRaw !== null || scrollRaw !== null || wormRaw !== null;
  return {
    enabled,
    simDays: simDaysRaw ? Number(simDaysRaw) : 0,
    rainMmH: rainRaw !== null ? Number(rainRaw) : null,
    timeOverrideMs: timeRaw ? Date.parse(timeRaw) : null,
    scrollMm: scrollRaw !== null ? Number(scrollRaw) : null,
    spawnWorm: wormRaw === '1',
  };
}

interface LiveStateFetch {
  state: SerializedWorldState;
  sync: { bootId: string; seq: number } | null;
}

async function fetchLiveState(): Promise<LiveStateFetch | null> {
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) return null;
    const sync = parseSyncHeader(res.headers.get('x-mushroom-sync'));
    const state = (await res.json()) as SerializedWorldState;
    return { state, sync };
  } catch {
    return null;
  }
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('terrarium') as HTMLCanvasElement;
  const soundBtn = document.getElementById('sound-btn') as HTMLButtonElement;
  const infoBtn = document.getElementById('info-btn') as HTMLButtonElement;
  const infoBackdrop = document.getElementById('info-backdrop') as HTMLDivElement;
  const infoPanelEl = document.getElementById('info-panel') as HTMLElement;

  const infoPanel = new InfoPanel(infoBtn, infoBackdrop, infoPanelEl);
  const audio = new TerrariumAudio();

  const updateSoundBtn = (): void => {
    const running = audio.isRunning();
    soundBtn.classList.toggle('muted', audio.isMuted());
    soundBtn.classList.toggle('active', running && !audio.isMuted());
    soundBtn.textContent = audio.isMuted() ? 'muted' : running ? 'sound' : 'sound off';
  };
  audio.setStateChangeHandler(updateSoundBtn);
  updateSoundBtn();

  soundBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    audio.toggleMute();
    updateSoundBtn();
  });

  // Only genuine user-activation gestures unlock AudioContext (never wheel, which leaves ctx suspended!)
  const unlockAudioOnGesture = (): void => {
    if (!audio.isRunning() && !audio.isMuted()) {
      audio.unlock();
      updateSoundBtn();
    }
  };
  window.addEventListener('pointerdown', unlockAudioOnGesture, { passive: true });
  window.addEventListener('click', unlockAudioOnGesture, { passive: true });
  window.addEventListener('keydown', unlockAudioOnGesture, { passive: true });

  const syncTabVisibility = (): void => {
    audio.setTabActive(!document.hidden);
  };
  document.addEventListener('visibilitychange', syncTabVisibility);
  window.addEventListener('pagehide', () => audio.setTabActive(false));
  window.addEventListener('pageshow', syncTabVisibility);
  syncTabVisibility();
  const preview = parsePreviewConfig();

  let state: WorldState;
  let geology: GeologyProfile;
  let syncCursor: { bootId: string; seq: number } | null = null;

  if (preview.enabled) {
    const baseMs = preview.timeOverrideMs ?? Date.now();
    const created = createInitialWorld(DEFAULT_WORLD_SEED, baseMs);
    state = created.state;
    geology = created.geology;
    if (preview.simDays > 0) {
      advanceWorldFast(state, geology, preview.simDays * 86400, 300);
    }
    if (preview.rainMmH !== null) {
      state.weather.raining = preview.rainMmH > 0;
      state.weather.rainIntensityMmH = preview.rainMmH;
      state.weather.cloudCover = preview.rainMmH > 0 ? 0.88 : 0.22;
      state.weather.humidity = preview.rainMmH > 0 ? 0.94 : 0.65;
      if (preview.rainMmH > 0) {
        // Soak top layers visibly & form droplets on cap for preview inspection
        advanceWorldFast(state, geology, 1800, 60);
      }
    }
    if (preview.spawnWorm && state.worms.length === 0) {
      const startY = 140;
      const pts = Array.from({ length: 14 }, (_, i) => ({ x: -45 - i * 3.8, y: startY + Math.sin(i * 0.45) * 4 }));
      state.worms.push({
        id: 999,
        points: pts,
        heading: 0.12,
        speedMmPerSec: 2.2,
        radiusMm: 3.1,
        phase: 0,
        state: 'foraging',
        ageSec: 20,
        maxLifeSec: 240,
        rootsEaten: 0,
        lengthCarvedMm: 60,
        targetDepthMm: 160,
      });
      stepWorld(state, geology, 2, state.lastTickAtMs + 2000);
    }
  } else {
    const remote = await fetchLiveState();
    if (remote) {
      state = deserializeWorld(remote.state);
      geology = generateGeology(state.seed);
      syncCursor = remote.sync;
    } else {
      const created = createInitialWorld(DEFAULT_WORLD_SEED, Date.now());
      state = created.state;
      geology = created.geology;
    }
  }

  const renderer = new TerrariumRenderer(canvas, geology);
  const grass = new MeadowGrass(geology.seed);
  const particles = new WeatherParticleSystem(geology.seed);
  const surfaceAtZeroMm = sampleSurfaceY(0, geology.seed);

  renderer.uploadWorldState(state);

  // Smooth inertial camera zoom (1x..5x) + scroll/pan state in world mm
  const MIN_ZOOM = 1.0;
  const MAX_ZOOM = 5.0;
  let zoom = 1.0;
  let targetZoom = 1.0;

  const getBaseViewSize = (): { w: number; h: number } => {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const w = clamp(aspect * 360, 310, WORLD_WIDTH_MM);
    const h = w / Math.max(0.4, aspect);
    return { w, h };
  };

  const initView = getBaseViewSize();
  let centerXMm = 0;
  let targetCenterXMm = 0;
  let centerYMm = (preview.scrollMm ?? SKY_TOP_MM) + initView.h * 0.5;
  let targetCenterYMm = centerYMm;

  const clampCameraTargets = (): void => {
    const base = getBaseViewSize();
    const tW = base.w / targetZoom;
    const tH = base.h / targetZoom;
    const maxPanX = Math.max(0, WORLD_HALF_WIDTH_MM - tW * 0.5);
    const minCy = SKY_TOP_MM + tH * 0.5;
    const maxCy = Math.max(minCy, WORLD_DEPTH_MM - tH * 0.5);
    targetCenterXMm = clamp(targetCenterXMm, -maxPanX, maxPanX);
    targetCenterYMm = clamp(targetCenterYMm, minCy, maxCy);

    const cW = base.w / zoom;
    const cH = base.h / zoom;
    const curMaxPanX = Math.max(0, WORLD_HALF_WIDTH_MM - cW * 0.5);
    const curMinCy = SKY_TOP_MM + cH * 0.5;
    const curMaxCy = Math.max(curMinCy, WORLD_DEPTH_MM - cH * 0.5);
    centerXMm = clamp(centerXMm, -curMaxPanX, curMaxPanX);
    centerYMm = clamp(centerYMm, curMinCy, curMaxCy);
  };

  const getCamera = (): CameraView => {
    clampCameraTargets();
    const base = getBaseViewSize();
    return {
      centerXMm,
      centerYMm,
      viewWidthMm: base.w / zoom,
      viewHeightMm: base.h / zoom,
    };
  };

  const zoomAtScreenPoint = (factor: number, clientX: number, clientY: number): void => {
    const nx = clientX / Math.max(1, window.innerWidth) - 0.5;
    const ny = clientY / Math.max(1, window.innerHeight) - 0.5;
    const base = getBaseViewSize();

    const prevW = base.w / targetZoom;
    const prevH = base.h / targetZoom;
    const anchorWorldX = targetCenterXMm + nx * prevW;
    const anchorWorldY = targetCenterYMm + ny * prevH;

    targetZoom = clamp(targetZoom * factor, MIN_ZOOM, MAX_ZOOM);
    const nextW = base.w / targetZoom;
    const nextH = base.h / targetZoom;

    targetCenterXMm = anchorWorldX - nx * nextW;
    targetCenterYMm = anchorWorldY - ny * nextH;
    clampCameraTargets();
  };

  const screenToWorldMm = (clientX: number, clientY: number): { x: number; y: number } => {
    const cam = getCamera();
    const nx = clientX / Math.max(1, window.innerWidth) - 0.5;
    const ny = clientY / Math.max(1, window.innerHeight) - 0.5;
    return {
      x: cam.centerXMm + nx * cam.viewWidthMm,
      y: cam.centerYMm + ny * cam.viewHeightMm,
    };
  };

  const handleResize = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(window.innerWidth * dpr));
    const h = Math.max(1, Math.floor(window.innerHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    renderer.resize(w, h);
    clampCameraTargets();
  };
  handleResize();
  window.addEventListener('resize', handleResize);

  // Smooth inertial scrolling + Ctrl+Wheel / trackpad pinch zoom!
  window.addEventListener(
    'wheel',
    (e) => {
      if (infoPanel.isOpen()) return;
      e.preventDefault();

      if (e.ctrlKey || e.metaKey) {
        // Exponential zoom curve handles both discrete mouse wheels and silky trackpad pinch!
        const clampedDelta = clamp(e.deltaY, -160, 160);
        const factor = Math.exp(-clampedDelta * 0.0045);
        zoomAtScreenPoint(factor, e.clientX, e.clientY);
        return;
      }

      const cam = getCamera();
      const mmPerPxY = cam.viewHeightMm / Math.max(1, window.innerHeight);
      const mmPerPxX = cam.viewWidthMm / Math.max(1, window.innerWidth);
      if (e.shiftKey) {
        targetCenterXMm += (e.deltaY + e.deltaX) * mmPerPxX * 0.92;
      } else {
        targetCenterYMm += e.deltaY * mmPerPxY * 0.92;
        if (Math.abs(e.deltaX) > 0.1) {
          targetCenterXMm += e.deltaX * mmPerPxX * 0.92;
        }
      }
      clampCameraTargets();
    },
    { passive: false },
  );

  window.addEventListener('keydown', (e) => {
    if (infoPanel.isOpen()) return;

    if (e.ctrlKey || e.metaKey) {
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        zoomAtScreenPoint(1.28, window.innerWidth * 0.5, window.innerHeight * 0.5);
        return;
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        zoomAtScreenPoint(1 / 1.28, window.innerWidth * 0.5, window.innerHeight * 0.5);
        return;
      }
      if (e.key === '0') {
        e.preventDefault();
        targetZoom = 1.0;
        targetCenterXMm = 0;
        clampCameraTargets();
        return;
      }
    }

    const cam = getCamera();
    const step = 55 / zoom;
    if (e.key === 'ArrowDown' || e.key === 's') targetCenterYMm += step;
    else if (e.key === 'ArrowUp' || e.key === 'w') targetCenterYMm -= step;
    else if (e.key === 'ArrowRight' || e.key === 'd') targetCenterXMm += step;
    else if (e.key === 'ArrowLeft' || e.key === 'a') targetCenterXMm -= step;
    else if (e.key === 'PageDown' || e.key === ' ') targetCenterYMm += cam.viewHeightMm * 0.72;
    else if (e.key === 'PageUp') targetCenterYMm -= cam.viewHeightMm * 0.72;
    else if (e.key === 'Home') targetCenterYMm = SKY_TOP_MM;
    else if (e.key === 'End') targetCenterYMm = WORLD_DEPTH_MM;
    clampCameraTargets();
  });

  // Mouse cursor tracking for realistic grass parting (explicitly does NOT disturb mushroom on hover!)
  let cursorActive = false;
  let cursorWorldX = 0;
  let cursorWorldY = -999;
  let cursorVelX = 0;
  let cursorVelY = 0;
  let lastCursorTime = performance.now();

  // Panning (drag when zoomed in or touch drag) + 2-finger pinch zoom
  const activeTouches = new Map<number, { x: number; y: number }>();
  let prevPinchDist = 0;
  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragLastX = 0;
  let dragLastY = 0;
  let dragMoved = false;

  // Mushroom click-to-shake damped 2-mode flexural spring physics
  let wobbleAngle = 0;
  let wobbleVel = 0;
  let wobbleSquash = 0;
  let wobbleSquashVel = 0;

  const hitTestMushroom = (worldX: number, worldY: number): boolean => {
    const m = state.mushroom;
    if (m.heightMm < 5) return false;
    const localX = worldX;
    const localY = surfaceAtZeroMm - worldY; // upward from soil
    const hitW = Math.max(m.capRadiusMm * 1.15, m.stipeRadiusMm * 1.8, 12);
    const hitH = m.heightMm + m.capRadiusMm * 0.35;
    return Math.abs(localX) <= hitW && localY >= -4 && localY <= hitH;
  };

  const triggerMushroomShake = (hitX: number): void => {
    const impulseDir = hitX >= 0 ? -1 : 1;
    wobbleVel += impulseDir * 4.2;
    wobbleSquashVel -= 0.85;

    const detached = shakeMushroom(state, Date.now());
    audio.playMushroomShake(detached.length);
    if (detached.length > 0) {
      particles.spawnShakenDroplets(detached, state.mushroom, impulseDir);
    }

    if (!preview.enabled) {
      void fetch('/api/shake', { method: 'POST' }).catch(() => {});
    }
  };

  const disturbUndergroundAt = (worldX: number, worldY: number, isClick: boolean): void => {
    const surf = sampleSurfaceY(worldX, geology.seed);
    if (worldY <= surf + 2) return;

    const rockHit = queryRockCollision(geology, worldX, worldY, 0);
    if (rockHit.hit) {
      if (isClick) audio.playSoilTap(true, 0.85);
      return;
    }

    const cell = worldToGrid(worldX, worldY);
    if (cell) {
      const mat = geology.materials[cell.idx] as SoilMaterial;
      if (isClick) {
        particles.spawnSoilCrumbs(worldX, worldY, mat, 9, 1.3);
        audio.playSoilTap(false, 0.65);
      } else {
        particles.spawnSoilCrumbs(worldX, worldY, mat, 2, 0.75);
      }
    }

    // Startle nearby earthworms on glass vibration!
    for (let i = 0; i < state.worms.length; i++) {
      const w = state.worms[i]!;
      const head = w.points[0]!;
      const dx = head.x - worldX;
      const dy = head.y - worldY;
      const d = Math.hypot(dx, dy);
      if (d < (isClick ? 75 : 42)) {
        w.heading = Math.atan2(dy, dx);
        w.phase += isClick ? 1.8 : 0.45;
        w.speedMmPerSec = Math.min(4.6, w.speedMmPerSec + (isClick ? 1.4 : 0.35));
      }
    }
  };

  let crumbMoveAcc = 0;

  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' && activeTouches.has(e.pointerId)) {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.size === 2) {
        const pts = [...activeTouches.values()];
        const a = pts[0]!;
        const b = pts[1]!;
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        if (prevPinchDist > 10 && dist > 10) {
          zoomAtScreenPoint(dist / prevPinchDist, (a.x + b.x) * 0.5, (a.y + b.y) * 0.5);
        }
        prevPinchDist = dist;
        dragMoved = true;
        return;
      }
    }

    const pos = screenToWorldMm(e.clientX, e.clientY);
    const now = performance.now();
    const dt = Math.max(0.004, (now - lastCursorTime) / 1000);
    if (cursorActive) {
      cursorVelX = (pos.x - cursorWorldX) / dt;
      cursorVelY = (pos.y - cursorWorldY) / dt;
      const moveDist = Math.hypot(pos.x - cursorWorldX, pos.y - cursorWorldY);
      crumbMoveAcc += moveDist;
      if (crumbMoveAcc > 14 && !dragging && !infoPanel.isOpen()) {
        crumbMoveAcc = 0;
        disturbUndergroundAt(pos.x, pos.y, false);
      }
    }
    cursorWorldX = pos.x;
    cursorWorldY = pos.y;
    cursorActive = true;
    lastCursorTime = now;

    if (dragging && (e.pointerType === 'touch' || zoom > 1.02)) {
      const dx = e.clientX - dragLastX;
      const dy = e.clientY - dragLastY;
      dragLastX = e.clientX;
      dragLastY = e.clientY;
      if (Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > 6) {
        dragMoved = true;
      }
      if (dragMoved) {
        const cam = getCamera();
        const mmPerPxX = cam.viewWidthMm / Math.max(1, window.innerWidth);
        const mmPerPxY = cam.viewHeightMm / Math.max(1, window.innerHeight);
        targetCenterXMm -= dx * mmPerPxX;
        targetCenterYMm -= dy * mmPerPxY;
        clampCameraTargets();
      }
    }

    if (dragging && dragMoved && zoom > 1.02) {
      canvas.style.cursor = 'grabbing';
    } else if (hitTestMushroom(pos.x, pos.y)) {
      canvas.style.cursor = 'pointer';
    } else if (zoom > 1.02) {
      canvas.style.cursor = 'grab';
    } else {
      canvas.style.cursor = 'default';
    }
  });

  canvas.addEventListener('pointerleave', () => {
    cursorActive = false;
    cursorVelX = 0;
    cursorVelY = 0;
    dragging = false;
  });

  canvas.addEventListener('pointerdown', (e) => {
    if (infoPanel.isOpen()) return;
    if (e.pointerType === 'touch') {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.size === 2) {
        const pts = [...activeTouches.values()];
        prevPinchDist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
      }
    }
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragLastX = e.clientX;
    dragLastY = e.clientY;
    dragMoved = false;
  });

  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') {
      activeTouches.delete(e.pointerId);
      if (activeTouches.size < 2) prevPinchDist = 0;
    }
    const wasDragging = dragging;
    dragging = false;
    if (!wasDragging || dragMoved || infoPanel.isOpen()) return;

    const pos = screenToWorldMm(e.clientX, e.clientY);
    if (hitTestMushroom(pos.x, pos.y)) {
      triggerMushroomShake(pos.x);
    } else {
      disturbUndergroundAt(pos.x, pos.y, true);
    }
  });

  canvas.addEventListener('pointercancel', (e) => {
    activeTouches.delete(e.pointerId);
    if (activeTouches.size < 2) prevPinchDist = 0;
    dragging = false;
  });

  // Live WebSocket stream to keep all viewers synced to the persistent server livestream
  let wsConnected = false;
  const connectWs = (): void => {
    if (preview.enabled) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = syncCursor
      ? `?boot=${encodeURIComponent(syncCursor.bootId)}&seq=${syncCursor.seq}`
      : '';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws${qs}`);
    ws.addEventListener('open', () => {
      wsConnected = true;
    });
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMessage;
        if (msg.type === 'snapshot') {
          state = deserializeWorld(msg.state);
          syncCursor = { bootId: msg.bootId, seq: msg.seq };
          renderer.uploadWorldState(state);
        } else if (msg.type === 'delta') {
          if (
            !syncCursor ||
            syncCursor.bootId !== msg.bootId ||
            syncCursor.seq !== msg.prevSeq
          ) {
            const resync: WsClientMessage = { type: 'resync' };
            ws.send(JSON.stringify(resync));
            return;
          }
          const { gridsChanged, nodesChanged } = applyWorldDelta(state, msg.delta);
          syncCursor = { bootId: msg.bootId, seq: msg.seq };
          if (gridsChanged || nodesChanged) {
            renderer.uploadWorldState(state, { grids: gridsChanged, nodes: nodesChanged });
          }
        } else if (msg.type === 'shake') {
          // Subtle sympathetic wobble if another viewer shakes the livestream mushroom!
          if (Math.abs(wobbleVel) < 0.4) {
            wobbleVel += 2.4;
            wobbleSquashVel -= 0.45;
          }
        }
      } catch {
        // Ignore malformed frame
      }
    });
    ws.addEventListener('close', () => {
      wsConnected = false;
      window.setTimeout(connectWs, 3000);
    });
    ws.addEventListener('error', () => {
      ws.close();
    });
  };
  connectWs();

  // Animation loop
  let prevFrameMs = performance.now();
  let lastInfoRenderMs = 0;
  let localSimAcc = 0;

  const frame = (nowPerfMs: number): void => {
    const dt = clamp((nowPerfMs - prevFrameMs) / 1000, 0.001, 0.05);
    prevFrameMs = nowPerfMs;

    // Smooth inertial zoom + pan easing (zero jitter, constant GPU cost!)
    const ease = clamp(dt * 12.0, 0, 1);
    zoom += (targetZoom - zoom) * ease;
    centerXMm += (targetCenterXMm - centerXMm) * ease;
    centerYMm += (targetCenterYMm - centerYMm) * ease;
    const cam = getCamera();

    // Decay cursor velocity gently when mouse stops moving
    cursorVelX *= Math.max(0, 1 - dt * 10);
    cursorVelY *= Math.max(0, 1 - dt * 10);

    // Update mushroom fleshy damped harmonic wobble
    const stiffness = 68;
    const damping = 5.4;
    const acc = -wobbleAngle * stiffness - wobbleVel * damping;
    wobbleVel += acc * dt;
    wobbleAngle = clamp(wobbleAngle + wobbleVel * dt, -0.34, 0.34);

    const sqAcc = -wobbleSquash * 115 - wobbleSquashVel * 7.2;
    wobbleSquashVel += sqAcc * dt;
    wobbleSquash = clamp(wobbleSquash + wobbleSquashVel * dt, -0.1, 0.1);

    // Local smooth worm interpolation / fallback sim tick if offline
    if (!wsConnected && !preview.enabled) {
      localSimAcc += dt;
      if (localSimAcc >= 1.0) {
        stepWorld(state, geology, localSimAcc, Date.now());
        syncCursor = null;
        renderer.uploadWorldState(state);
        localSimAcc = 0;
      }
    } else if (state.worms.length > 0) {
      // Smooth continuous peristaltic phase animation at 60fps between 1s server ticks
      for (let i = 0; i < state.worms.length; i++) {
        state.worms[i]!.phase += dt * 3.8;
      }
    }

    const realNowMs = preview.timeOverrideMs ?? Date.now();
    const astro = computePragueAstronomy(realNowMs);
    const timeSec = nowPerfMs / 1000;

    // Update interactive grass, weather particles, and procedural nature audio
    const rainRate = state.weather.raining ? state.weather.rainIntensityMmH : 0;
    const isCursorLive = cursorActive && !infoPanel.isOpen();
    const grassRes = grass.update(
      dt,
      timeSec,
      state.weather.windSpeedMs,
      rainRate,
      state.weather.humidity,
      cursorWorldX,
      cursorWorldY,
      cursorVelX,
      cursorVelY,
      isCursorLive,
    );

    if (grassRes.disturbedTips.length > 0) {
      for (const tip of grassRes.disturbedTips) {
        particles.spawnGrassDewFlick(tip.x, tip.y, tip.vx, tip.vy);
      }
    }

    const camTopMm = cam.centerYMm - cam.viewHeightMm * 0.5;
    const camBotMm = cam.centerYMm + cam.viewHeightMm * 0.5;
    particles.update(
      dt,
      state.weather.raining,
      rainRate,
      state.weather.windSpeedMs,
      camTopMm,
      camBotMm,
      cursorWorldX,
      cursorWorldY,
      isCursorLive,
      (impact) => audio.playDropletSplash(impact),
    );

    const depthSubmerge = clamp((camTopMm + 110) / 260, 0, 1);
    const wormVisible = state.worms.some((w) => {
      const head = w.points[0]!;
      return head.y >= camTopMm - 40 && head.y <= camBotMm + 40;
    });
    audio.update(
      dt,
      {
        depthSubmerge,
        rainIntensity: rainRate,
        windSpeed: state.weather.windSpeedMs,
        daylight: astro.daylight,
        grassRustle: grassRes.rustleEnergy,
        wormActivity: wormVisible ? 1 : 0,
      },
      timeSec,
    );

    renderer.render(
      state,
      astro,
      cam,
      grass,
      particles,
      { angle: wobbleAngle, squash: wobbleSquash },
      { worldX: cursorWorldX, worldY: cursorWorldY, active: isCursorLive },
      timeSec,
    );

    if (infoPanel.isOpen() && nowPerfMs - lastInfoRenderMs > 400) {
      lastInfoRenderMs = nowPerfMs;
      infoPanel.render(computeWorldMetrics(state, geology, realNowMs));
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

void bootstrap();
