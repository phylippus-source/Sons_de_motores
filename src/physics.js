/**
 * Física do Motor Diesel (Clean-Room espelhando mapThrottle, curves.h e engineMassSimulation).
 * Zero dependências de DOM ou Web Audio API para portabilidade 1:1 em C++ no ESP32.
 */

export const MIN_RPM_UNITS = 0;
export const MAX_RPM_UNITS = 500;
export const REFERENCE_TICK_SECONDS = 0.002;
export const THROTTLE_FADER_TICK_SECONDS = 0.0005;

export const CURVE_LINEAR_HEAVY_TRUCK = Object.freeze([
  [0, 0],
  [83, 120],
  [166, 196],
  [250, 272],
  [333, 348],
  [416, 424],
  [500, 500],
  [600, 500],
  [700, 500],
  [800, 500],
  [900, 500],
  [1000, 500],
  [1100, 500]
]);

export const DEFAULT_ENGINE_CONFIG = Object.freeze({
  acc: 2,
  dec: 1,
  maxRpmPercentage: 290,
  idleVolumePercentage: 80,
  revVolumePercentage: 80,
  engineIdleVolumePercentage: 50,
  engineRevVolumePercentage: 50,
  fullThrottleVolumePercentage: 150,
  revSwitchPoint: 50,
  idleEndPoint: 500,
  idleVolumeProportionPercentage: 100,
  masterVolumePercentage: 80,
  idleDisplayRpm: 600
});

export function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function linearMap(value, inMin, inMax, outMin, outMax) {
  if (inMax === inMin) {
    return outMin;
  }
  return ((value - inMin) * (outMax - outMin)) / (inMax - inMin) + outMin;
}

/**
 * Interpolação linear por segmentos idêntica à função `reMap()` de `curves.h`.
 * @param {readonly (readonly [number, number])[]} points
 * @param {number} input
 * @returns {number}
 */
export function reMap(points, input) {
  if (!points || points.length === 0) {
    return 0;
  }
  if (input <= points[0][0]) {
    return points[0][1];
  }
  const lastIndex = points.length - 1;
  if (input >= points[lastIndex][0]) {
    return points[lastIndex][1];
  }

  for (let i = 0; i < lastIndex; i++) {
    const x0 = points[i][0];
    const y0 = points[i][1];
    const x1 = points[i + 1][0];
    const y1 = points[i + 1][1];
    if (input >= x0 && input <= x1) {
      if (x1 === x0) return y0;
      const slope = (y0 - y1) / (x0 - x1);
      return slope * (input - x0) + y0;
    }
  }
  return points[lastIndex][1];
}

/**
 * Calcula a razão de velocidade de reprodução (pitch DDS) equivalente ao timer variável do ESP32.
 * @param {number} currentRpm - RPM interno na escala 0..500
 * @param {number} maxRpmPercentage - Ex.: 290 significa 2.9x na rotação máxima
 * @returns {number}
 */
export function computePlaybackRate(currentRpm, maxRpmPercentage) {
  const normalizedRpm = clamp(currentRpm, MIN_RPM_UNITS, MAX_RPM_UNITS) / MAX_RPM_UNITS;
  const minPeriodRatio = 100 / clamp(maxRpmPercentage, 100, 500);
  const periodRatio = 1 + normalizedRpm * (minPeriodRatio - 1);
  return 1 / periodRatio;
}

/**
 * Calcula os pesos complementares de crossfade entre Idle e Rev conforme o RPM atual.
 */
export function computeIdleRevMixWeights(
  currentRpm,
  revSwitchPoint,
  idleEndPoint,
  idleVolumeProportionPercentage
) {
  const effectiveIdleEnd = Math.max(idleEndPoint, revSwitchPoint + 1);
  const proportion = clamp(idleVolumeProportionPercentage, 0, 100);

  let idlePct;
  if (currentRpm <= revSwitchPoint) {
    idlePct = proportion;
  } else if (currentRpm >= effectiveIdleEnd) {
    idlePct = 0;
  } else {
    idlePct = linearMap(currentRpm, effectiveIdleEnd, revSwitchPoint, 0, proportion);
  }

  idlePct = clamp(idlePct, 0, 100);
  return {
    idleMixWeight: idlePct / 100,
    revMixWeight: (100 - idlePct) / 100
  };
}

export class EnginePhysics {
  constructor(config = {}) {
    this.config = { ...DEFAULT_ENGINE_CONFIG };
    this.engineRunning = true;
    this.throttlePercent = 0;
    this.currentThrottle = 0;
    this.currentThrottleFaded = 0;
    this.targetRpm = 0;
    this.currentRpm = 0;
    this.engineLoad = 0;
    this.updateConfig(config);
  }

  updateConfig(partial = {}) {
    if (!partial || typeof partial !== 'object') {
      return { ...this.config };
    }

    if (Number.isFinite(partial.acc)) {
      this.config.acc = clamp(partial.acc, 0.5, 50);
    }
    if (Number.isFinite(partial.dec)) {
      this.config.dec = clamp(partial.dec, 0.5, 50);
    }
    if (Number.isFinite(partial.maxRpmPercentage)) {
      this.config.maxRpmPercentage = clamp(partial.maxRpmPercentage, 100, 450);
    }
    if (Number.isFinite(partial.idleVolumePercentage)) {
      this.config.idleVolumePercentage = clamp(partial.idleVolumePercentage, 0, 300);
    }
    if (Number.isFinite(partial.revVolumePercentage)) {
      this.config.revVolumePercentage = clamp(partial.revVolumePercentage, 0, 300);
    }
    if (Number.isFinite(partial.engineIdleVolumePercentage)) {
      this.config.engineIdleVolumePercentage = clamp(partial.engineIdleVolumePercentage, 0, 100);
    }
    if (Number.isFinite(partial.engineRevVolumePercentage)) {
      this.config.engineRevVolumePercentage = clamp(partial.engineRevVolumePercentage, 0, 100);
    }
    if (Number.isFinite(partial.fullThrottleVolumePercentage)) {
      this.config.fullThrottleVolumePercentage = clamp(partial.fullThrottleVolumePercentage, 0, 300);
    }
    if (Number.isFinite(partial.revSwitchPoint)) {
      this.config.revSwitchPoint = clamp(partial.revSwitchPoint, 0, 490);
    }
    if (Number.isFinite(partial.idleEndPoint)) {
      this.config.idleEndPoint = clamp(partial.idleEndPoint, 10, 500);
    }
    if (this.config.idleEndPoint < this.config.revSwitchPoint + 10) {
      this.config.idleEndPoint = Math.min(500, this.config.revSwitchPoint + 10);
      if (this.config.revSwitchPoint > this.config.idleEndPoint - 10) {
        this.config.revSwitchPoint = Math.max(0, this.config.idleEndPoint - 10);
      }
    }
    if (Number.isFinite(partial.idleVolumeProportionPercentage)) {
      this.config.idleVolumeProportionPercentage = clamp(partial.idleVolumeProportionPercentage, 0, 100);
    }
    if (Number.isFinite(partial.masterVolumePercentage)) {
      this.config.masterVolumePercentage = clamp(partial.masterVolumePercentage, 0, 200);
    }
    if (Number.isFinite(partial.idleDisplayRpm)) {
      this.config.idleDisplayRpm = clamp(partial.idleDisplayRpm, 200, 3000);
    }

    return { ...this.config };
  }

  setThrottlePercent(percent) {
    const safePercent = Number.isFinite(percent) ? clamp(percent, 0, 100) : 0;
    this.throttlePercent = safePercent;
    this.currentThrottle = safePercent * 5;
  }

  setEngineRunning(running) {
    this.engineRunning = Boolean(running);
  }

  reset() {
    this.throttlePercent = 0;
    this.currentThrottle = 0;
    this.currentThrottleFaded = 0;
    this.targetRpm = 0;
    this.currentRpm = 0;
    this.engineLoad = 0;
  }

  step(dtSeconds) {
    const dt = Number.isFinite(dtSeconds) ? clamp(dtSeconds, 0, 0.05) : 0;

    this.targetRpm = this.engineRunning
      ? reMap(CURVE_LINEAR_HEAVY_TRUCK, this.currentThrottle)
      : 0;

    const faderTarget = this.engineRunning ? this.currentThrottle : 0;
    const faderStep = 2 * (dt / THROTTLE_FADER_TICK_SECONDS);
    if (this.currentThrottleFaded < faderTarget) {
      this.currentThrottleFaded = Math.min(faderTarget, this.currentThrottleFaded + faderStep);
    } else if (this.currentThrottleFaded > faderTarget) {
      this.currentThrottleFaded = Math.max(faderTarget, this.currentThrottleFaded - faderStep);
    }

    const tickScale = dt / REFERENCE_TICK_SECONDS;
    if (this.engineRunning && this.targetRpm > this.currentRpm) {
      this.currentRpm = Math.min(
        this.targetRpm,
        this.currentRpm + this.config.acc * tickScale,
        MAX_RPM_UNITS
      );
    } else if (this.targetRpm < this.currentRpm) {
      this.currentRpm = Math.max(
        this.targetRpm,
        this.currentRpm - this.config.dec * tickScale,
        MIN_RPM_UNITS
      );
    }

    this.engineLoad = clamp(this.currentThrottle - this.currentRpm, 0, 180);
    return this.getState();
  }

  getState() {
    const playbackRate = computePlaybackRate(this.currentRpm, this.config.maxRpmPercentage);
    const displayRpm = this.config.idleDisplayRpm * playbackRate;

    const throttleDependentIdlePct = this.engineRunning
      ? linearMap(
          this.currentThrottleFaded,
          0,
          MAX_RPM_UNITS,
          this.config.engineIdleVolumePercentage,
          this.config.fullThrottleVolumePercentage
        )
      : 0;

    const throttleDependentRevPct = this.engineRunning
      ? linearMap(
          this.currentThrottleFaded,
          0,
          MAX_RPM_UNITS,
          this.config.engineRevVolumePercentage,
          this.config.fullThrottleVolumePercentage
        )
      : 0;

    const { idleMixWeight, revMixWeight } = computeIdleRevMixWeights(
      this.currentRpm,
      this.config.revSwitchPoint,
      this.config.idleEndPoint,
      this.config.idleVolumeProportionPercentage
    );

    const idleGain =
      (throttleDependentIdlePct / 100) *
      (this.config.idleVolumePercentage / 100) *
      idleMixWeight;
    const revGain =
      (throttleDependentRevPct / 100) *
      (this.config.revVolumePercentage / 100) *
      revMixWeight;
    const masterGain = this.config.masterVolumePercentage / 100;

    return {
      engineRunning: this.engineRunning,
      throttlePercent: this.throttlePercent,
      currentThrottle: this.currentThrottle,
      currentThrottleFaded: this.currentThrottleFaded,
      targetRpm: this.targetRpm,
      currentRpm: this.currentRpm,
      engineLoad: this.engineLoad,
      playbackRate,
      displayRpm,
      idleMixWeight,
      revMixWeight,
      idleGain,
      revGain,
      masterGain
    };
  }
}
