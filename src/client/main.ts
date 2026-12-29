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
  SoilMaterial,
  WORLD_DEPTH_MM,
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

async function fetchLiveState(): Promise<SerializedWorldState | null> {
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as SerializedWorldState;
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
    soundBtn.classList.toggle('muted', audio.isMuted());
    soundBtn.classList.toggle('active', audio.isUnlocked() && !audio.isMuted());
    soundBtn.textContent = audio.isMuted() ? 'muted' : 'sound';
  };
  soundBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    audio.toggleMute();
    updateSoundBtn();
  });

  const unlockAudioOnce = (): void => {
    if (!audio.isUnlocked() && !audio.isMuted()) {
      audio.unlock();
      updateSoundBtn();
    }
  };
  window.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
  window.addEventListener('wheel', unlockAudioOnce, { passive: true });
  window.addEventListener('keydown', unlockAudioOnce, { passive: true });
  const preview = parsePreviewConfig();

  let state: WorldState;
  let geology: GeologyProfile;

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
      state = deserializeWorld(remote);
      geology = generateGeology(state.seed);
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

  // Camera scroll state (in mm from top of sky)
  let scrollTopMm = preview.scrollMm ?? SKY_TOP_MM;
  let targetScrollTopMm = scrollTopMm;

  const getCamera = (): CameraView => {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    // Keep hero framing ideal on desktop & mobile: ~640mm width on 16:9, ~360mm vertical viewport
    const viewWidthMm = clamp(aspect * 360, 310, WORLD_WIDTH_MM);
    const viewHeightMm = viewWidthMm / Math.max(0.4, aspect);
    const maxTopMm = Math.max(SKY_TOP_MM, WORLD_DEPTH_MM - viewHeightMm);
    targetScrollTopMm = clamp(targetScrollTopMm, SKY_TOP_MM, maxTopMm);
    scrollTopMm = clamp(scrollTopMm, SKY_TOP_MM, maxTopMm);
    return {
      centerXMm: 0,
      centerYMm: scrollTopMm + viewHeightMm * 0.5,
      viewWidthMm,
      viewHeightMm,
    };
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
  };
  handleResize();
  window.addEventListener('resize', handleResize);

  // Smooth inertial scrolling (wheel + touch drag + keyboard)
  window.addEventListener(
    'wheel',
    (e) => {
      if (infoPanel.isOpen()) return;
      e.preventDefault();
      const cam = getCamera();
      const mmPerPx = cam.viewHeightMm / Math.max(1, window.innerHeight);
      targetScrollTopMm += e.deltaY * mmPerPx * 0.92;
    },
    { passive: false },
  );

  window.addEventListener('keydown', (e) => {
    if (infoPanel.isOpen()) return;
    const cam = getCamera();
    if (e.key === 'ArrowDown' || e.key === 's') targetScrollTopMm += 55;
    else if (e.key === 'ArrowUp' || e.key === 'w') targetScrollTopMm -= 55;
    else if (e.key === 'PageDown' || e.key === ' ') targetScrollTopMm += cam.viewHeightMm * 0.72;
    else if (e.key === 'PageUp') targetScrollTopMm -= cam.viewHeightMm * 0.72;
    else if (e.key === 'Home') targetScrollTopMm = SKY_TOP_MM;
    else if (e.key === 'End') targetScrollTopMm = WORLD_DEPTH_MM;
  });

  // Mouse cursor tracking for realistic grass parting (explicitly does NOT disturb mushroom on hover!)
  let cursorActive = false;
  let cursorWorldX = 0;
  let cursorWorldY = -999;
  let cursorVelX = 0;
  let cursorVelY = 0;
  let lastCursorTime = performance.now();

  // Touch drag scrolling + tap detection
  let touchDragging = false;
  let touchStartY = 0;
  let touchLastY = 0;
  let touchMoved = false;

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
        audio.playSoilTap(false, 0.75);
      } else {
        particles.spawnSoilCrumbs(worldX, worldY, mat, 2, 0.75);
        audio.playSoilTap(false, 0.32);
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
    const pos = screenToWorldMm(e.clientX, e.clientY);
    const now = performance.now();
    const dt = Math.max(0.004, (now - lastCursorTime) / 1000);
    if (cursorActive) {
      cursorVelX = (pos.x - cursorWorldX) / dt;
      cursorVelY = (pos.y - cursorWorldY) / dt;
      const moveDist = Math.hypot(pos.x - cursorWorldX, pos.y - cursorWorldY);
      crumbMoveAcc += moveDist;
      if (crumbMoveAcc > 14 && !infoPanel.isOpen()) {
        crumbMoveAcc = 0;
        disturbUndergroundAt(pos.x, pos.y, false);
      }
    }
    cursorWorldX = pos.x;
    cursorWorldY = pos.y;
    cursorActive = true;
    lastCursorTime = now;

    if (touchDragging && e.pointerType === 'touch') {
      const dy = e.clientY - touchLastY;
      touchLastY = e.clientY;
      if (Math.abs(e.clientY - touchStartY) > 6) touchMoved = true;
      const cam = getCamera();
      const mmPerPx = cam.viewHeightMm / Math.max(1, window.innerHeight);
      targetScrollTopMm -= dy * mmPerPx * 1.15;
    }

    canvas.style.cursor = hitTestMushroom(pos.x, pos.y) ? 'pointer' : 'default';
  });

  canvas.addEventListener('pointerleave', () => {
    cursorActive = false;
    cursorVelX = 0;
    cursorVelY = 0;
  });

  canvas.addEventListener('pointerdown', (e) => {
    if (infoPanel.isOpen()) return;
    if (e.pointerType === 'touch') {
      touchDragging = true;
      touchStartY = e.clientY;
      touchLastY = e.clientY;
      touchMoved = false;
    }
    const pos = screenToWorldMm(e.clientX, e.clientY);
    if (e.pointerType !== 'touch') {
      if (hitTestMushroom(pos.x, pos.y)) {
        triggerMushroomShake(pos.x);
      } else {
        disturbUndergroundAt(pos.x, pos.y, true);
      }
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') {
      const pos = screenToWorldMm(e.clientX, e.clientY);
      if (!touchMoved) {
        if (hitTestMushroom(pos.x, pos.y)) {
          triggerMushroomShake(pos.x);
        } else {
          disturbUndergroundAt(pos.x, pos.y, true);
        }
      }
      touchDragging = false;
    }
  });

  // Live WebSocket stream to keep all viewers synced to the persistent server livestream
  let wsConnected = false;
  const connectWs = (): void => {
    if (preview.enabled) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.addEventListener('open', () => {
      wsConnected = true;
    });
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as
          | { type: 'snapshot'; state: SerializedWorldState }
          | { type: 'shake'; count: number };
        if (msg.type === 'snapshot') {
          state = deserializeWorld(msg.state);
          renderer.uploadWorldState(state);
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

    // Smooth camera scroll easing
    scrollTopMm += (targetScrollTopMm - scrollTopMm) * clamp(dt * 10.5, 0, 1);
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
        renderer.uploadWorldState(state);
        localSimAcc = 0;
      }
    } else if (state.worms.length > 0) {
      // Smooth continuous peristaltic phase animation at 60fps between 1s server ticks
      for (let i = 0; i < state.worms.length; i++) {
        state.worms[i]!.phase += dt * 3.8;
      }
      renderer.uploadWorldState(state);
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
      cursorWorldX,
      cursorWorldY,
      cursorVelX,
      cursorVelY,
      isCursorLive,
    );

    if ((state.weather.raining || state.weather.humidity > 0.72) && grassRes.disturbedTips.length > 0) {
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
