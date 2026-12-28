import type { WorldMetrics } from '../shared/types';

function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  return `${m}m ${rem}s`;
}

function fmtLength(mm: number): string {
  if (mm >= 1000) return `${(mm / 1000).toFixed(2)} m`;
  return `${mm.toFixed(1)} mm`;
}

function fmtNum(v: number, digits = 1): string {
  return v.toFixed(digits);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function metricRow(label: string, value: string): string {
  return `<div class="m-row"><span class="m-k">${escapeHtml(label)}</span><span class="m-v">${escapeHtml(value)}</span></div>`;
}

export class InfoPanel {
  private readonly btn: HTMLButtonElement;
  private readonly backdrop: HTMLDivElement;
  private readonly panel: HTMLElement;
  private open = false;

  constructor(btn: HTMLButtonElement, backdrop: HTMLDivElement, panel: HTMLElement) {
    this.btn = btn;
    this.backdrop = backdrop;
    this.panel = panel;

    this.btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggle();
    });

    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.open) this.close();
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  toggle(): void {
    this.open = !this.open;
    this.backdrop.hidden = !this.open;
    this.btn.classList.toggle('active', this.open);
  }

  close(): void {
    this.open = false;
    this.backdrop.hidden = true;
    this.btn.classList.remove('active');
  }

  render(m: WorldMetrics): void {
    if (!this.open) return;

    const rainText = m.environment.raining
      ? `Raining (${fmtNum(m.environment.rainIntensityMmH, 2)} mm/h) · ${m.environment.rainingStations
          .slice(0, 4)
          .map((s) => s.name)
          .join(', ')}${m.environment.rainingStations.length > 4 ? ` +${m.environment.rainingStations.length - 4}` : ''}`
      : `Dry across ${m.environment.totalStationsPolled} Czech stations`;

    this.panel.innerHTML = `
      <div class="m-head">
        <div>
          <div class="m-species">${escapeHtml(m.specimen.species)}</div>
          <div class="m-sub">${escapeHtml(m.specimen.czechName)} · ${escapeHtml(m.specimen.status)}</div>
        </div>
        <button class="m-close" type="button" aria-label="Close">×</button>
      </div>

      <div class="m-grid">
        <section class="m-sec">
          <h3>Specimen</h3>
          ${metricRow('Stage', m.specimen.stageLabel)}
          ${metricRow('Biological age', fmtDuration(m.specimen.ageSec))}
          ${metricRow('Growth progress', `${fmtNum(m.specimen.growthPct, 2)}%`)}
          ${metricRow('Vitality index', `${fmtNum(m.specimen.vitalityPct, 1)}%`)}
          ${metricRow('Hydraulic turgor', `${fmtNum(m.specimen.turgorMpa, 2)} MPa`)}
          ${metricRow('Fresh biomass', `${fmtNum(m.specimen.biomassFreshG, 2)} g`)}
          ${metricRow('Dry biomass', `${fmtNum(m.specimen.biomassDryG, 3)} g`)}
          ${metricRow('Tissue hydration', `${fmtNum(m.specimen.waterContentPct, 1)}%`)}
        </section>

        <section class="m-sec">
          <h3>Fruiting Body</h3>
          ${metricRow('Emergence', m.fruitingBody.visibleAboveGround ? 'Above humus' : 'Subterranean')}
          ${metricRow('Height', `${fmtNum(m.fruitingBody.heightMm, 2)} mm`)}
          ${metricRow('Cap diameter', `${fmtNum(m.fruitingBody.capDiameterMm, 2)} mm`)}
          ${metricRow('Cap openness', `${fmtNum(m.fruitingBody.capOpennessPct, 1)}%`)}
          ${metricRow('Stipe diameter', `${fmtNum(m.fruitingBody.stipeDiameterMm, 2)} mm`)}
          ${metricRow('Gill exposure', `${fmtNum(m.fruitingBody.gillExposurePct, 1)}%`)}
          ${metricRow('Spore maturity', `${fmtNum(m.fruitingBody.sporeMaturityPct, 1)}%`)}
          ${metricRow('Surface droplets', `${m.fruitingBody.dropletCount} (${fmtNum(m.fruitingBody.dropletVolumeUl, 1)} µL)`)}
          ${metricRow('Disturbances / shakes', String(m.fruitingBody.shakeCount))}
        </section>

        <section class="m-sec">
          <h3>Mycelium & Roots</h3>
          ${metricRow('Total network length', fmtLength(m.mycelium.totalLengthMm))}
          ${metricRow('Active root length', fmtLength(m.mycelium.aliveLengthMm))}
          ${metricRow('Decaying severed length', fmtLength(m.mycelium.decayingLengthMm))}
          ${metricRow('Max single root length', fmtLength(m.mycelium.maxRootLengthMm))}
          ${metricRow('Average branch length', fmtLength(m.mycelium.avgBranchLengthMm))}
          ${metricRow('Max rooting depth', fmtLength(m.mycelium.maxDepthMm))}
          ${metricRow('Lateral spread', fmtLength(m.mycelium.maxSpreadMm))}
          ${metricRow('Branches / offshoots', String(m.mycelium.branchCount))}
          ${metricRow('Active growing tips', String(m.mycelium.activeTips))}
          ${metricRow('Nodes (alive / severed)', `${m.mycelium.aliveNodes} / ${m.mycelium.severedNodes}`)}
          ${metricRow('Bifurcation ratio', fmtNum(m.mycelium.bifurcationRatio, 2))}
          ${metricRow('Colonized hull area', `${fmtNum(m.mycelium.colonizedAreaCm2, 1)} cm²`)}
          ${metricRow('Water absorption zone', `${fmtNum(m.mycelium.absorptionZoneAreaCm2, 1)} cm²`)}
          ${metricRow('Hyphal density', `${fmtNum(m.mycelium.rootDensityMmPerCm2, 2)} mm/cm²`)}
          ${metricRow('Cord diameter (avg / max)', `${fmtNum(m.mycelium.avgCordDiameterUm, 0)} / ${fmtNum(m.mycelium.maxCordDiameterUm, 0)} µm`)}
          ${metricRow('Worm-severed / composted', `${m.mycelium.totalRootsSevered} / ${m.mycelium.totalRootsComposted}`)}
        </section>

        <section class="m-sec">
          <h3>Hydrology</h3>
          ${metricRow('Internal water reserve', `${fmtNum(m.hydrology.waterReserveMl, 2)} / ${fmtNum(m.hydrology.maxWaterReserveMl, 0)} mL`)}
          ${metricRow('Root water uptake', `${fmtNum(m.hydrology.waterUptakeMlPerHour, 3)} mL/h`)}
          ${metricRow('Cap transpiration', `${fmtNum(m.hydrology.transpirationMlPerHour, 3)} mL/h`)}
          ${metricRow('Net hydraulic balance', `${m.hydrology.netWaterBalanceMlPerHour >= 0 ? '+' : ''}${fmtNum(m.hydrology.netWaterBalanceMlPerHour, 3)} mL/h`)}
          ${metricRow('Cumulative water drawn', `${fmtNum(m.hydrology.totalWaterConsumedMl, 2)} mL`)}
          ${metricRow('Rhizosphere moisture', `${fmtNum(m.hydrology.rhizosphereMoisturePct, 1)}%`)}
          ${metricRow('Mean soil moisture', `${fmtNum(m.hydrology.avgSoilMoisturePct, 1)}%`)}
          ${metricRow('Top / Sub / Deep', `${fmtNum(m.hydrology.topsoilMoisturePct, 0)}% / ${fmtNum(m.hydrology.subsoilMoisturePct, 0)}% / ${fmtNum(m.hydrology.deepMoisturePct, 0)}%`)}
          ${metricRow('Wet front depth', `${fmtNum(m.hydrology.wetFrontDepthCm, 1)} cm`)}
          ${metricRow('Cumulative rainfall', `${fmtNum(m.hydrology.totalRainReceivedMm, 2)} mm`)}
        </section>

        <section class="m-sec">
          <h3>Geology & Soil Fauna</h3>
          ${metricRow('Humus / Loam', `${fmtNum(m.soilEcology.composition.humusPct, 1)}% / ${fmtNum(m.soilEcology.composition.loamPct, 1)}%`)}
          ${metricRow('Sand / Clay', `${fmtNum(m.soilEcology.composition.sandPct, 1)}% / ${fmtNum(m.soilEcology.composition.clayPct, 1)}%`)}
          ${metricRow('Sandstone / Granite', `${fmtNum(m.soilEcology.composition.sandstonePct, 1)}% / ${fmtNum(m.soilEcology.composition.granitePct, 1)}%`)}
          ${metricRow('Embedded stones', String(m.soilEcology.composition.rockCount))}
          ${metricRow('Active humus fertilizer', `${fmtNum(m.soilEcology.activeFertilizerMg, 1)} mg`)}
          ${metricRow('Recycled from roots', `${fmtNum(m.soilEcology.totalFertilizerGeneratedMg, 1)} mg`)}
          ${metricRow('Active earthworms', `${m.soilEcology.activeWorms} (${m.soilEcology.totalWormVisits} visits)`)}
          ${metricRow('Open burrow area', `${fmtNum(m.soilEcology.activeBurrowAreaCm2, 1)} cm²`)}
          ${metricRow('Total tunnels carved', `${fmtNum(m.soilEcology.totalTunnelCarvedCm, 1)} cm`)}
        </section>

        <section class="m-sec">
          <h3>Czech Environment</h3>
          ${metricRow('Prague time', `${m.environment.pragueDate} ${m.environment.pragueClock}`)}
          ${metricRow('Sky phase', m.environment.skyPhase)}
          ${metricRow('Sun elevation', `${fmtNum(m.environment.sunAltitudeDeg, 1)}°`)}
          ${metricRow('Moon elevation', `${fmtNum(m.environment.moonAltitudeDeg, 1)}°`)}
          ${metricRow('Lunar phase', `${m.environment.moonPhaseName} (${fmtNum(m.environment.moonIlluminationPct, 0)}%)`)}
          ${metricRow('Czech precipitation', rainText)}
          ${metricRow('Cloud cover', `${fmtNum(m.environment.cloudCoverPct, 0)}%`)}
          ${metricRow('Air temp / Humidity', `${fmtNum(m.environment.temperatureC, 1)} °C · ${fmtNum(m.environment.humidityPct, 0)}%`)}
          ${metricRow('Surface wind', `${fmtNum(m.environment.windSpeedMs, 1)} m/s`)}
        </section>
      </div>
    `;

    const closeBtn = this.panel.querySelector('.m-close');
    closeBtn?.addEventListener('click', () => this.close());
  }
}
