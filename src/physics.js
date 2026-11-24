/**
 * Física do Motor Diesel (Clean-Room espelhando mapThrottle, curves.h, engineMassSimulation e máquina de estados).
 * Zero dependências de DOM ou Web Audio API para portabilidade 1:1 em C++ no ESP32.
 */

export const MIN_RPM_UNITS = 0;
export const MAX_RPM_UNITS = 500;
export const OVER_REV_MAX_RPM = 580;
export const MAX_GEAR = 6;
export const VIRTUAL_SPEED_TO_KMH = 0.18;
export const REFERENCE_TICK_SECONDS = 0.002;
export const THROTTLE_FADER_TICK_SECONDS = 0.0005;

export const ENGINE_STATE = Object.freeze({
  OFF: 'OFF',
  STARTING: 'STARTING',
  RUNNING: 'RUNNING',
  STOPPING: 'STOPPING',
  PARKING_BRAKE: 'PARKING_BRAKE'
});

export const GEARBOX_MODES = Object.freeze({
  DIRECT: 'DIRECT',
  AUTO: 'AUTO',
  MANUAL: 'MANUAL'
});

export const DEFAULT_GEAR_RATIOS = Object.freeze([0, 3.8, 2.7, 1.95, 1.42, 1.0, 0.78]);

export const KNOCK_CYLINDER_MODES = Object.freeze([
  'V8',
  'V8_468',
  'R6',
  'R6_2',
  'V2',
  'FLAT'
]);

const VALID_ENGINE_STATES = new Set(Object.values(ENGINE_STATE));
const VALID_GEARBOX_MODES = new Set(Object.values(GEARBOX_MODES));
const VALID_KNOCK_MODES = new Set(KNOCK_CYLINDER_MODES);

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
  idleDisplayRpm: 600,

  startVolumePercentage: 140,
  dieselKnockVolumePercentage: 400,
  dieselKnockIdleVolumePercentage: 0,
  dieselKnockStartPoint: 10,
  dieselKnockInterval: 8,
  dieselKnockAdaptiveVolumePercentage: 30,
  knockCylinderMode: 'V8',
  wastegateVolumePercentage: 250,
  wastegateIdleVolumePercentage: 1,
  wastegateDropThreshold: 70,
  wastegateCooldownSeconds: 1.0,
  brakeVolumePercentage: 150,
  parkingBrakeVolumePercentage: 150,
  hornVolumePercentage: 120,
  clipMode: 'hard',
  clipDrive: 1.0,

  gearboxMode: GEARBOX_MODES.DIRECT,
  gearRatios: DEFAULT_GEAR_RATIOS,
  shiftingVolumePercentage: 150,
  shiftDurationSeconds: 0.32,
  shiftCooldownSeconds: 0.45,
  autoUpshiftRpm: 465,
  autoDownshiftRpm: 165,

  jakeBrakeVolumePercentage: 130,
  jakeBrakeIdleVolumePercentage: 0,
  jakeBrakeMinRpm: 180,
  jakeBrakeAuto: false,

  lpfEnabled: false,
  lpfMinCutoffHz: 900,
  lpfMaxCutoffHz: 7500,
  bitDepth: 16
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
 * Suporta sobregiro transitório (redução múltipla de marchas) até OVER_REV_MAX_RPM (580).
 * @param {number} currentRpm - RPM interno na escala 0..500 (até 580 em redução brusca)
 * @param {number} maxRpmPercentage - Ex.: 290 significa 2.9x na rotação máxima
 * @returns {number}
 */
export function computePlaybackRate(currentRpm, maxRpmPercentage) {
  const safeMaxPct = clamp(maxRpmPercentage, 100, 500);
  if (currentRpm <= MAX_RPM_UNITS) {
    const normalizedRpm = clamp(currentRpm, MIN_RPM_UNITS, MAX_RPM_UNITS) / MAX_RPM_UNITS;
    const minPeriodRatio = 100 / safeMaxPct;
    const periodRatio = 1 + normalizedRpm * (minPeriodRatio - 1);
    return 1 / periodRatio;
  }

  const maxRate = safeMaxPct / 100;
  const clampedOver = clamp(currentRpm, MAX_RPM_UNITS, OVER_REV_MAX_RPM);
  const overRatio = (clampedOver - MAX_RPM_UNITS) / MAX_RPM_UNITS;
  return maxRate * (1 + overRatio * 0.85);
}

function sanitizeGearRatios(candidate, fallback = DEFAULT_GEAR_RATIOS) {
  const out = [...fallback];
  out[0] = 0;
  if (!Array.isArray(candidate)) {
    return out;
  }
  for (let g = 1; g <= MAX_GEAR; g++) {
    const val = Number(candidate[g]);
    if (Number.isFinite(val)) {
      out[g] = clamp(val, 0.45, 6.0);
    }
  }
  return out;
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
  constructor(config = {}, options = {}) {
    this.config = {
      ...DEFAULT_ENGINE_CONFIG,
      gearRatios: [...DEFAULT_GEAR_RATIOS]
    };
    const initialState = options?.initialState ?? ENGINE_STATE.RUNNING;
    this.engineState = VALID_ENGINE_STATES.has(initialState)
      ? initialState
      : ENGINE_STATE.RUNNING;

    this.throttlePercent = 0;
    this.currentThrottle = 0;
    this.currentThrottleFaded = 0;
    this.targetRpm = 0;
    this.currentRpm = 0;
    this.engineLoad = 0;

    this.startDurationSeconds = 1.22;
    this.parkingBrakeDurationSeconds = 1.5;
    this.stoppingDurationSeconds = 1.8;
    this.startElapsedSeconds = 0;
    this.stoppingElapsedSeconds = 0;
    this.stoppingStartPlaybackRate = 1.0;
    this.stoppingStartIdleGain = 0.4;
    this.parkingBrakeElapsedSeconds = 0;

    this.startSeq = 0;
    this.wastegateSeq = 0;
    this.airBrakeSeq = 0;
    this.parkingBrakeSeq = 0;
    this.shiftingSeq = 0;
    this.hornActive = false;

    this.wastegateCooldownRemaining = 0;
    this.recentThrottlePeak = 0;
    this.wastegateLatchedFactor = 1.0;

    this.currentGear = 0;
    this.virtualSpeed = 0;
    this.clutchEngaged = false;
    this.shiftInProgress = false;
    this.shiftDirection = 0;
    this.shiftTimer = 0;
    this.shiftCooldown = 0;
    this.overRevActive = false;

    this.jakeBrakeManual = false;
    this.jakeBrakeActive = false;

    this.updateConfig(config);
    this.currentGear = this.config.gearboxMode === GEARBOX_MODES.AUTO ? 1 : 0;
  }

  get engineRunning() {
    return this.engineState === ENGINE_STATE.RUNNING;
  }

  set engineRunning(running) {
    this.setEngineRunning(running);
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
      this.config.idleVolumeProportionPercentage = clamp(
        partial.idleVolumeProportionPercentage,
        0,
        100
      );
    }
    if (Number.isFinite(partial.masterVolumePercentage)) {
      this.config.masterVolumePercentage = clamp(partial.masterVolumePercentage, 0, 200);
    }
    if (Number.isFinite(partial.idleDisplayRpm)) {
      this.config.idleDisplayRpm = clamp(partial.idleDisplayRpm, 200, 3000);
    }

    if (Number.isFinite(partial.startVolumePercentage)) {
      this.config.startVolumePercentage = clamp(partial.startVolumePercentage, 0, 300);
    }
    if (Number.isFinite(partial.dieselKnockVolumePercentage)) {
      this.config.dieselKnockVolumePercentage = clamp(partial.dieselKnockVolumePercentage, 0, 800);
    }
    if (Number.isFinite(partial.dieselKnockIdleVolumePercentage)) {
      this.config.dieselKnockIdleVolumePercentage = clamp(
        partial.dieselKnockIdleVolumePercentage,
        0,
        100
      );
    }
    if (Number.isFinite(partial.dieselKnockStartPoint)) {
      this.config.dieselKnockStartPoint = clamp(partial.dieselKnockStartPoint, 0, 450);
    }
    if (Number.isFinite(partial.dieselKnockInterval)) {
      this.config.dieselKnockInterval = Math.round(clamp(partial.dieselKnockInterval, 1, 20));
    }
    if (Number.isFinite(partial.dieselKnockAdaptiveVolumePercentage)) {
      this.config.dieselKnockAdaptiveVolumePercentage = clamp(
        partial.dieselKnockAdaptiveVolumePercentage,
        0,
        100
      );
    }
    if (typeof partial.knockCylinderMode === 'string' && VALID_KNOCK_MODES.has(partial.knockCylinderMode)) {
      this.config.knockCylinderMode = partial.knockCylinderMode;
    }
    if (Number.isFinite(partial.wastegateVolumePercentage)) {
      this.config.wastegateVolumePercentage = clamp(partial.wastegateVolumePercentage, 0, 350);
    }
    if (Number.isFinite(partial.wastegateIdleVolumePercentage)) {
      this.config.wastegateIdleVolumePercentage = clamp(
        partial.wastegateIdleVolumePercentage,
        0,
        100
      );
    }
    if (Number.isFinite(partial.wastegateDropThreshold)) {
      this.config.wastegateDropThreshold = clamp(partial.wastegateDropThreshold, 10, 400);
    }
    if (Number.isFinite(partial.wastegateCooldownSeconds)) {
      this.config.wastegateCooldownSeconds = clamp(partial.wastegateCooldownSeconds, 0.1, 5.0);
    }
    if (Number.isFinite(partial.brakeVolumePercentage)) {
      this.config.brakeVolumePercentage = clamp(partial.brakeVolumePercentage, 0, 300);
    }
    if (Number.isFinite(partial.parkingBrakeVolumePercentage)) {
      this.config.parkingBrakeVolumePercentage = clamp(
        partial.parkingBrakeVolumePercentage,
        0,
        300
      );
    }
    if (Number.isFinite(partial.hornVolumePercentage)) {
      this.config.hornVolumePercentage = clamp(partial.hornVolumePercentage, 0, 300);
    }
    if (partial.clipMode === 'hard' || partial.clipMode === 'soft') {
      this.config.clipMode = partial.clipMode;
    }
    if (Number.isFinite(partial.clipDrive)) {
      this.config.clipDrive = clamp(partial.clipDrive, 0.5, 4.0);
    }

    if (typeof partial.gearboxMode === 'string' && VALID_GEARBOX_MODES.has(partial.gearboxMode)) {
      const prevMode = this.config.gearboxMode;
      this.config.gearboxMode = partial.gearboxMode;
      if (partial.gearboxMode === GEARBOX_MODES.DIRECT) {
        this.currentGear = 0;
        this.shiftInProgress = false;
        this.shiftDirection = 0;
        this.shiftTimer = 0;
        this.clutchEngaged = false;
        this.overRevActive = false;
      } else if (prevMode === GEARBOX_MODES.DIRECT && this.currentGear === 0) {
        this.currentGear = 1;
      }
    }
    if (Array.isArray(partial.gearRatios)) {
      this.config.gearRatios = sanitizeGearRatios(partial.gearRatios, this.config.gearRatios);
    }
    if (Number.isFinite(partial.shiftingVolumePercentage)) {
      this.config.shiftingVolumePercentage = clamp(partial.shiftingVolumePercentage, 0, 300);
    }
    if (Number.isFinite(partial.shiftDurationSeconds)) {
      this.config.shiftDurationSeconds = clamp(partial.shiftDurationSeconds, 0.05, 1.5);
    }
    if (Number.isFinite(partial.shiftCooldownSeconds)) {
      this.config.shiftCooldownSeconds = clamp(partial.shiftCooldownSeconds, 0.05, 2.0);
    }
    if (Number.isFinite(partial.autoUpshiftRpm)) {
      this.config.autoUpshiftRpm = clamp(partial.autoUpshiftRpm, 250, 495);
    }
    if (Number.isFinite(partial.autoDownshiftRpm)) {
      this.config.autoDownshiftRpm = clamp(partial.autoDownshiftRpm, 60, 320);
    }

    if (Number.isFinite(partial.jakeBrakeVolumePercentage)) {
      this.config.jakeBrakeVolumePercentage = clamp(partial.jakeBrakeVolumePercentage, 0, 300);
    }
    if (Number.isFinite(partial.jakeBrakeIdleVolumePercentage)) {
      this.config.jakeBrakeIdleVolumePercentage = clamp(
        partial.jakeBrakeIdleVolumePercentage,
        0,
        100
      );
    }
    if (Number.isFinite(partial.jakeBrakeMinRpm)) {
      this.config.jakeBrakeMinRpm = clamp(partial.jakeBrakeMinRpm, 40, 400);
    }
    if (typeof partial.jakeBrakeAuto === 'boolean') {
      this.config.jakeBrakeAuto = partial.jakeBrakeAuto;
    }

    if (typeof partial.lpfEnabled === 'boolean') {
      this.config.lpfEnabled = partial.lpfEnabled;
    }
    if (Number.isFinite(partial.lpfMinCutoffHz)) {
      this.config.lpfMinCutoffHz = clamp(partial.lpfMinCutoffHz, 250, 4000);
    }
    if (Number.isFinite(partial.lpfMaxCutoffHz)) {
      this.config.lpfMaxCutoffHz = clamp(partial.lpfMaxCutoffHz, 1200, 16000);
    }
    if (this.config.lpfMaxCutoffHz < this.config.lpfMinCutoffHz + 200) {
      this.config.lpfMaxCutoffHz = Math.min(16000, this.config.lpfMinCutoffHz + 200);
    }
    if (partial.bitDepth === 8 || partial.bitDepth === 16) {
      this.config.bitDepth = partial.bitDepth;
    }

    return {
      ...this.config,
      gearRatios: [...this.config.gearRatios]
    };
  }

  setEventDurations({ startSeconds, parkingBrakeSeconds } = {}) {
    if (Number.isFinite(startSeconds) && startSeconds > 0) {
      this.startDurationSeconds = clamp(startSeconds, 0.05, 15);
    }
    if (Number.isFinite(parkingBrakeSeconds) && parkingBrakeSeconds > 0) {
      this.parkingBrakeDurationSeconds = clamp(parkingBrakeSeconds, 0.05, 15);
    }
  }

  setGearboxMode(mode) {
    if (!VALID_GEARBOX_MODES.has(mode)) {
      return;
    }
    const prevMode = this.config.gearboxMode;
    this.config.gearboxMode = mode;
    if (mode === GEARBOX_MODES.DIRECT) {
      this.currentGear = 0;
      this.shiftInProgress = false;
      this.shiftDirection = 0;
      this.shiftTimer = 0;
      this.clutchEngaged = false;
      this.overRevActive = false;
    } else if (prevMode === GEARBOX_MODES.DIRECT && this.currentGear === 0) {
      this.currentGear = 1;
    } else if (mode === GEARBOX_MODES.AUTO && this.currentGear === 0) {
      this.currentGear = 1;
    }
  }

  setGearRatio(gear, ratio) {
    const idx = Math.trunc(gear);
    if (idx < 1 || idx > MAX_GEAR || !Number.isFinite(ratio)) {
      return;
    }
    const nextRatios = [...this.config.gearRatios];
    nextRatios[idx] = clamp(ratio, 0.45, 6.0);
    this.config.gearRatios = nextRatios;
  }

  resetGearRatios() {
    this.config.gearRatios = [...DEFAULT_GEAR_RATIOS];
  }

  setGear(gear) {
    const nextGear = clamp(Math.round(gear), 0, MAX_GEAR);
    const prevGear = this.currentGear;
    if (nextGear === prevGear) {
      return false;
    }

    this.currentGear = nextGear;

    if (nextGear === 0 || prevGear === 0) {
      this.shiftInProgress = false;
      this.shiftDirection = 0;
      this.shiftTimer = 0;
      this.clutchEngaged = false;
      this.overRevActive = false;
      if (this.engineState === ENGINE_STATE.RUNNING) {
        this.shiftingSeq++;
      }
      return true;
    }

    if (this.engineState !== ENGINE_STATE.RUNNING) {
      return true;
    }

    const prevRatio = this.config.gearRatios[prevGear];
    const nextRatio = this.config.gearRatios[nextGear];
    this.shiftingSeq++;
    this.shiftCooldown = this.config.shiftCooldownSeconds;

    if (nextRatio > prevRatio) {
      this.shiftDirection = -1;
      this.shiftInProgress = true;
      this.shiftTimer = 0.12;
      this.clutchEngaged = false;
      this.wastegateCooldownRemaining = Math.max(this.wastegateCooldownRemaining, 0.45);
    } else {
      this.shiftDirection = 1;
      this.shiftInProgress = true;
      this.shiftTimer = this.config.shiftDurationSeconds;
      this.clutchEngaged = false;
      if (
        this.currentRpm > 310 &&
        this.throttlePercent > 60 &&
        this.wastegateCooldownRemaining <= 0
      ) {
        this.wastegateLatchedFactor = 0.85;
        this.wastegateSeq++;
        this.wastegateCooldownRemaining = this.config.wastegateCooldownSeconds;
      }
    }
    return true;
  }

  shiftUp() {
    if (this.currentGear >= MAX_GEAR) {
      return false;
    }
    const nextGear = this.currentGear === 0 ? 1 : this.currentGear + 1;
    return this.setGear(nextGear);
  }

  shiftDown() {
    if (this.currentGear <= 1) {
      return false;
    }
    return this.setGear(this.currentGear - 1);
  }

  setJakeBrakeManual(active) {
    this.jakeBrakeManual = Boolean(active);
  }

  setThrottlePercent(percent) {
    const safePercent = Number.isFinite(percent) ? clamp(percent, 0, 100) : 0;
    this.throttlePercent = safePercent;
    this.currentThrottle = safePercent * 5;
  }

  setEngineRunning(running) {
    if (Boolean(running)) {
      this.engineState = ENGINE_STATE.RUNNING;
      this.recentThrottlePeak = this.currentThrottle;
    } else {
      this.engineState = ENGINE_STATE.OFF;
      this.jakeBrakeActive = false;
      this.overRevActive = false;
    }
    this.startElapsedSeconds = 0;
    this.stoppingElapsedSeconds = 0;
    this.parkingBrakeElapsedSeconds = 0;
  }

  requestStart() {
    if (
      this.engineState === ENGINE_STATE.OFF ||
      this.engineState === ENGINE_STATE.PARKING_BRAKE ||
      this.engineState === ENGINE_STATE.STOPPING
    ) {
      this.engineState = ENGINE_STATE.STARTING;
      this.startElapsedSeconds = 0;
      this.currentRpm = 0;
      this.targetRpm = 0;
      this.currentThrottleFaded = 0;
      this.engineLoad = 0;
      this.virtualSpeed = 0;
      this.shiftInProgress = false;
      this.shiftDirection = 0;
      this.shiftTimer = 0;
      this.clutchEngaged = false;
      this.overRevActive = false;
      this.jakeBrakeActive = false;
      if (this.config.gearboxMode === GEARBOX_MODES.AUTO && this.currentGear === 0) {
        this.currentGear = 1;
      }
      this.startSeq++;
    }
  }

  requestStop() {
    if (
      this.engineState === ENGINE_STATE.RUNNING ||
      this.engineState === ENGINE_STATE.STARTING
    ) {
      const currentState = this.getState();
      const baseIdleGain =
        (this.config.engineIdleVolumePercentage / 100) *
        (this.config.idleVolumePercentage / 100);
      this.stoppingStartPlaybackRate = computePlaybackRate(
        this.currentRpm,
        this.config.maxRpmPercentage
      );
      this.stoppingStartIdleGain = Math.max(
        baseIdleGain,
        currentState.idleGain + currentState.revGain
      );
      this.engineState = ENGINE_STATE.STOPPING;
      this.stoppingElapsedSeconds = 0;
      this.wastegateCooldownRemaining = 0;
      this.jakeBrakeActive = false;
      this.jakeBrakeManual = false;
      this.overRevActive = false;
      this.shiftInProgress = false;
    }
  }

  toggleIgnition() {
    if (
      this.engineState === ENGINE_STATE.OFF ||
      this.engineState === ENGINE_STATE.PARKING_BRAKE ||
      this.engineState === ENGINE_STATE.STOPPING
    ) {
      this.requestStart();
    } else {
      this.requestStop();
    }
  }

  triggerWastegate() {
    this.wastegateLatchedFactor = 1.0;
    this.wastegateSeq++;
  }

  triggerAirBrake() {
    this.airBrakeSeq++;
  }

  triggerParkingBrake() {
    this.parkingBrakeSeq++;
  }

  setHornActive(active) {
    this.hornActive = Boolean(active);
  }

  reset() {
    this.throttlePercent = 0;
    this.currentThrottle = 0;
    this.currentThrottleFaded = 0;
    this.targetRpm = 0;
    this.currentRpm = 0;
    this.engineLoad = 0;
    this.virtualSpeed = 0;
    this.clutchEngaged = false;
    this.shiftInProgress = false;
    this.shiftDirection = 0;
    this.shiftTimer = 0;
    this.shiftCooldown = 0;
    this.overRevActive = false;
    this.jakeBrakeManual = false;
    this.jakeBrakeActive = false;
    this.recentThrottlePeak = 0;
    this.wastegateCooldownRemaining = 0;
    this.hornActive = false;
    this.currentGear = this.config.gearboxMode === GEARBOX_MODES.AUTO ? 1 : 0;
  }

  stepRunningDirect(faderStep, tickScale) {
    this.clutchEngaged = false;
    this.shiftInProgress = false;
    this.shiftDirection = 0;
    this.overRevActive = false;
    this.virtualSpeed = Math.max(0, this.virtualSpeed - faderStep * 0.5);

    this.targetRpm = reMap(CURVE_LINEAR_HEAVY_TRUCK, this.currentThrottle);
    this.advanceThrottleFader(faderStep);

    if (this.targetRpm > this.currentRpm) {
      this.currentRpm = Math.min(
        this.targetRpm,
        this.currentRpm + this.config.acc * tickScale,
        MAX_RPM_UNITS
      );
    } else if (this.targetRpm < this.currentRpm) {
      const manualJakeExtra = this.jakeBrakeManual ? this.config.dec * 1.2 * tickScale : 0;
      this.currentRpm = Math.max(
        this.targetRpm,
        this.currentRpm - (this.config.dec * tickScale + manualJakeExtra),
        MIN_RPM_UNITS
      );
    }

    const minManualRpm = Math.min(80, this.config.jakeBrakeMinRpm);
    this.jakeBrakeActive = this.jakeBrakeManual && this.currentRpm >= minManualRpm;
    this.engineLoad = this.jakeBrakeActive
      ? 0
      : clamp(this.currentThrottle - this.currentRpm, 0, 180);
  }

  stepRunningGeared(dt, faderStep, tickScale) {
    this.advanceThrottleFader(faderStep);

    const ratio = this.config.gearRatios[this.currentGear] || 1.0;
    const topRatio = Math.max(0.45, this.config.gearRatios[MAX_GEAR] || 0.78);
    const gearMaxSpeed = MAX_RPM_UNITS / ratio;
    const topVehicleSpeed = MAX_RPM_UNITS / topRatio;

    if (this.shiftCooldown > 0) {
      this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    }
    if (this.shiftInProgress) {
      this.shiftTimer -= dt;
      if (this.shiftTimer <= 0) {
        this.shiftTimer = 0;
        this.shiftInProgress = false;
      }
    }

    const minManualRpm = Math.min(80, this.config.jakeBrakeMinRpm);
    const manualJake = this.jakeBrakeManual && this.currentRpm >= minManualRpm;
    const autoJake =
      this.config.jakeBrakeAuto &&
      !this.shiftInProgress &&
      this.throttlePercent <= 5 &&
      this.currentRpm >= this.config.jakeBrakeMinRpm &&
      this.virtualSpeed > 25;
    this.jakeBrakeActive = manualJake || autoJake;

    const preCoupledRpm = this.virtualSpeed * ratio;
    const overRevExcess = Math.max(0, preCoupledRpm - MAX_RPM_UNITS);
    const desiredSpeed =
      this.config.gearboxMode === GEARBOX_MODES.AUTO
        ? (this.throttlePercent / 100) * topVehicleSpeed
        : (this.throttlePercent / 100) * gearMaxSpeed;

    if (
      !this.shiftInProgress &&
      !this.jakeBrakeActive &&
      this.throttlePercent > 0 &&
      overRevExcess <= 0 &&
      desiredSpeed > this.virtualSpeed &&
      this.virtualSpeed < gearMaxSpeed
    ) {
      const accelRate = (36 + 15 * ratio) * Math.max(0.25, this.throttlePercent / 100);
      this.virtualSpeed = Math.min(
        gearMaxSpeed,
        desiredSpeed,
        this.virtualSpeed + accelRate * dt
      );
    } else {
      const gearDrag = 28 + 11 * ratio;
      const overRevBrake = overRevExcess > 0 ? 115 + overRevExcess * 0.45 : 0;
      const jakeDrag = this.jakeBrakeActive ? 120 : 0;
      this.virtualSpeed = Math.max(
        0,
        this.virtualSpeed - (gearDrag + overRevBrake + jakeDrag) * dt
      );
    }

    const rawCoupledRpm = this.virtualSpeed * ratio;
    const coupledRpm = clamp(rawCoupledRpm, 0, OVER_REV_MAX_RPM);
    const launchSlip = this.currentGear === 1 && this.virtualSpeed < 28 && this.currentRpm < 240;
    this.clutchEngaged = !this.shiftInProgress && !launchSlip;

    if (this.shiftInProgress) {
      if (this.shiftDirection > 0) {
        this.targetRpm = clamp(rawCoupledRpm, 0, MAX_RPM_UNITS);
        if (this.currentRpm > this.targetRpm) {
          const dropStep = Math.max(this.config.dec * 4.5, 11) * tickScale;
          this.currentRpm = Math.max(this.targetRpm, this.currentRpm - dropStep);
        }
      } else {
        this.targetRpm = coupledRpm;
        if (this.targetRpm > this.currentRpm) {
          const spikeStep = Math.max(this.config.acc * 6.0, 15) * tickScale;
          this.currentRpm = Math.min(this.targetRpm, this.currentRpm + spikeStep);
        }
      }
    } else if (!this.clutchEngaged) {
      const freeRevRpm = reMap(CURVE_LINEAR_HEAVY_TRUCK, this.currentThrottle);
      this.targetRpm = Math.max(freeRevRpm, coupledRpm);
      if (this.targetRpm > this.currentRpm) {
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
    } else {
      this.targetRpm = coupledRpm;
      if (this.targetRpm > this.currentRpm) {
        const fastDownshift =
          this.shiftDirection < 0 || rawCoupledRpm > MAX_RPM_UNITS || this.throttlePercent < 25;
        const stepUp =
          (fastDownshift
            ? Math.max(this.config.acc * 6.5, 16)
            : Math.max(this.config.acc * 3.5, 8)) * tickScale;
        this.currentRpm = Math.min(this.targetRpm, this.currentRpm + stepUp, OVER_REV_MAX_RPM);
      } else if (this.targetRpm < this.currentRpm) {
        const stepDown = Math.max(this.config.dec * 2.5, 3) * tickScale;
        this.currentRpm = Math.max(this.targetRpm, this.currentRpm - stepDown, MIN_RPM_UNITS);
      }
    }

    this.overRevActive =
      this.currentRpm > MAX_RPM_UNITS + 5 || rawCoupledRpm > MAX_RPM_UNITS + 5;
    if (this.currentRpm >= coupledRpm - 5 && this.throttlePercent > 25 && !this.shiftInProgress) {
      this.shiftDirection = 0;
    }

    if ((this.shiftInProgress && this.shiftDirection > 0) || this.jakeBrakeActive) {
      this.engineLoad = 0;
    } else if (
      this.overRevActive ||
      (this.shiftDirection < 0 && this.currentRpm > coupledRpm - 15)
    ) {
      this.engineLoad = clamp(120 + (this.currentRpm - 250) * 0.4, 90, 180);
    } else {
      this.engineLoad = clamp(
        this.currentThrottle * 0.45 + Math.max(0, this.currentThrottle - this.currentRpm) * 0.65,
        0,
        180
      );
    }

    if (
      this.config.gearboxMode === GEARBOX_MODES.AUTO &&
      !this.shiftInProgress &&
      this.shiftCooldown <= 0
    ) {
      const throttleNorm = clamp(this.throttlePercent / 100, 0, 1);
      const effUpshift = linearMap(
        throttleNorm,
        0.12,
        1.0,
        Math.min(this.config.autoUpshiftRpm, 315),
        this.config.autoUpshiftRpm
      );
      if (
        this.currentGear < MAX_GEAR &&
        this.throttlePercent >= 12 &&
        this.currentRpm >= effUpshift &&
        this.virtualSpeed > 32
      ) {
        this.setGear(this.currentGear + 1);
      } else if (this.currentGear > 1) {
        const kickdown =
          this.throttlePercent >= 85 && this.currentRpm < 255 && this.virtualSpeed > 35;
        const downThreshold = this.jakeBrakeActive
          ? Math.max(this.config.autoDownshiftRpm, 235)
          : this.config.autoDownshiftRpm;
        if (kickdown || this.currentRpm <= downThreshold) {
          this.setGear(this.currentGear - 1);
        }
      }
    }
  }

  advanceThrottleFader(faderStep) {
    if (this.currentThrottleFaded < this.currentThrottle) {
      this.currentThrottleFaded = Math.min(
        this.currentThrottle,
        this.currentThrottleFaded + faderStep
      );
    } else if (this.currentThrottleFaded > this.currentThrottle) {
      this.currentThrottleFaded = Math.max(
        this.currentThrottle,
        this.currentThrottleFaded - faderStep
      );
    }
  }

  step(dtSeconds) {
    const dt = Number.isFinite(dtSeconds) ? clamp(dtSeconds, 0, 0.05) : 0;
    const faderStep = 2 * (dt / THROTTLE_FADER_TICK_SECONDS);
    const tickScale = dt / REFERENCE_TICK_SECONDS;

    if (this.engineState === ENGINE_STATE.STARTING) {
      this.startElapsedSeconds += dt;
      this.targetRpm = 0;
      this.currentRpm = 0;
      this.currentThrottleFaded = 0;
      this.engineLoad = 0;
      this.jakeBrakeActive = false;
      this.overRevActive = false;
      if (this.startElapsedSeconds >= this.startDurationSeconds) {
        this.engineState = ENGINE_STATE.RUNNING;
        this.airBrakeSeq++;
        this.recentThrottlePeak = this.currentThrottle;
      }
      return this.getState();
    }

    if (this.engineState === ENGINE_STATE.STOPPING) {
      this.targetRpm = 0;
      this.currentThrottleFaded = Math.max(0, this.currentThrottleFaded - faderStep);
      this.currentRpm = Math.max(0, this.currentRpm - this.config.dec * tickScale);
      this.engineLoad = 0;
      this.jakeBrakeActive = false;
      this.overRevActive = false;
      this.clutchEngaged = false;
      this.virtualSpeed = Math.max(0, this.virtualSpeed - 80 * dt);

      this.stoppingElapsedSeconds += dt;
      if (this.stoppingElapsedSeconds >= this.stoppingDurationSeconds) {
        this.engineState = ENGINE_STATE.PARKING_BRAKE;
        this.parkingBrakeElapsedSeconds = 0;
        this.parkingBrakeSeq++;
        this.currentRpm = 0;
        this.targetRpm = 0;
      }
      return this.getState();
    }

    if (this.engineState === ENGINE_STATE.PARKING_BRAKE) {
      this.parkingBrakeElapsedSeconds += dt;
      this.targetRpm = 0;
      this.currentRpm = 0;
      this.currentThrottleFaded = 0;
      this.engineLoad = 0;
      this.jakeBrakeActive = false;
      this.overRevActive = false;
      this.virtualSpeed = 0;
      if (this.parkingBrakeElapsedSeconds >= this.parkingBrakeDurationSeconds) {
        this.engineState = ENGINE_STATE.OFF;
      }
      return this.getState();
    }

    if (this.engineState === ENGINE_STATE.OFF) {
      this.targetRpm = 0;
      this.currentThrottleFaded = Math.max(0, this.currentThrottleFaded - faderStep);
      this.currentRpm = Math.max(0, this.currentRpm - this.config.dec * tickScale);
      this.engineLoad = 0;
      this.jakeBrakeActive = false;
      this.overRevActive = false;
      this.clutchEngaged = false;
      this.virtualSpeed = Math.max(0, this.virtualSpeed - 80 * dt);
      return this.getState();
    }

    // ENGINE_STATE.RUNNING
    if (this.config.gearboxMode === GEARBOX_MODES.DIRECT || this.currentGear === 0) {
      this.stepRunningDirect(faderStep, tickScale);
    } else {
      this.stepRunningGeared(dt, faderStep, tickScale);
    }

    // Wastegate automático em queda brusca de acelerador (suprimido durante redução de marcha)
    if (this.wastegateCooldownRemaining > 0) {
      this.wastegateCooldownRemaining = Math.max(0, this.wastegateCooldownRemaining - dt);
    }
    this.recentThrottlePeak = Math.max(
      this.currentThrottle,
      this.recentThrottlePeak - dt * 65
    );
    if (
      this.shiftDirection >= 0 &&
      this.currentRpm > 80 &&
      this.recentThrottlePeak - this.currentThrottle > this.config.wastegateDropThreshold &&
      this.wastegateCooldownRemaining <= 0
    ) {
      this.wastegateLatchedFactor = clamp(
        linearMap(
          this.currentRpm,
          0,
          MAX_RPM_UNITS,
          Math.max(30, this.config.wastegateIdleVolumePercentage),
          100
        ) / 100,
        0.3,
        1.0
      );
      this.wastegateSeq++;
      this.wastegateCooldownRemaining = this.config.wastegateCooldownSeconds;
      this.recentThrottlePeak = this.currentThrottle;
    }

    return this.getState();
  }

  getState() {
    const isRunning = this.engineState === ENGINE_STATE.RUNNING;
    const isStopping = this.engineState === ENGINE_STATE.STOPPING;
    const isActiveEngine = isRunning || isStopping;

    const stopProgress = isStopping
      ? clamp(this.stoppingElapsedSeconds / this.stoppingDurationSeconds, 0, 1)
      : 0;
    const playbackRate = isStopping
      ? 0.22 + (this.stoppingStartPlaybackRate - 0.22) * Math.pow(1 - stopProgress, 1.35)
      : computePlaybackRate(this.currentRpm, this.config.maxRpmPercentage);

    const displayRpm = isActiveEngine ? this.config.idleDisplayRpm * playbackRate : 0;

    const { idleMixWeight, revMixWeight } = computeIdleRevMixWeights(
      this.currentRpm,
      this.config.revSwitchPoint,
      this.config.idleEndPoint,
      this.config.idleVolumeProportionPercentage
    );

    let idleGain = 0;
    let revGain = 0;

    if (isRunning) {
      const screamFloor =
        this.currentGear >= 1 &&
        !this.jakeBrakeActive &&
        (this.overRevActive || (this.shiftDirection < 0 && this.currentRpm > 200))
          ? clamp((this.currentRpm - 180) * 1.65, 0, MAX_RPM_UNITS)
          : 0;
      const revEnergyThrottle = Math.max(this.currentThrottleFaded, screamFloor);

      const throttleDependentIdlePct = linearMap(
        this.currentThrottleFaded,
        0,
        MAX_RPM_UNITS,
        this.config.engineIdleVolumePercentage,
        this.config.fullThrottleVolumePercentage
      );
      const throttleDependentRevPct = linearMap(
        revEnergyThrottle,
        0,
        MAX_RPM_UNITS,
        this.config.engineRevVolumePercentage,
        this.config.fullThrottleVolumePercentage
      );
      idleGain =
        (throttleDependentIdlePct / 100) *
        (this.config.idleVolumePercentage / 100) *
        idleMixWeight;
      revGain =
        (throttleDependentRevPct / 100) *
        (this.config.revVolumePercentage / 100) *
        revMixWeight;
    } else if (isStopping) {
      idleGain = this.stoppingStartIdleGain * Math.pow(1 - stopProgress, 1.4);
    }

    const startGain =
      (this.config.engineIdleVolumePercentage / 100) *
      (this.config.startVolumePercentage / 100);

    let knockGain = 0;
    if (isRunning && !this.jakeBrakeActive) {
      const throttleDependentKnockPct =
        this.currentThrottleFaded > this.config.dieselKnockStartPoint
          ? linearMap(
              this.currentThrottleFaded,
              this.config.dieselKnockStartPoint,
              MAX_RPM_UNITS,
              this.config.dieselKnockIdleVolumePercentage,
              100
            )
          : this.config.dieselKnockIdleVolumePercentage;
      knockGain =
        (this.config.dieselKnockVolumePercentage / 100) *
        (clamp(throttleDependentKnockPct, 0, 100) / 100);
    }

    const rpmDependentJakePct = isRunning
      ? linearMap(
          clamp(this.currentRpm, 0, MAX_RPM_UNITS),
          0,
          MAX_RPM_UNITS,
          this.config.jakeBrakeIdleVolumePercentage,
          100
        )
      : 0;
    const jakeBrakeGain =
      (clamp(rpmDependentJakePct, 0, 100) / 100) *
      (this.config.jakeBrakeVolumePercentage / 100);

    const wastegateGain =
      (this.config.wastegateVolumePercentage / 100) * this.wastegateLatchedFactor;

    const airBrakeGain = this.config.brakeVolumePercentage / 100;
    const parkingBrakeGain = this.config.parkingBrakeVolumePercentage / 100;
    const shiftingGain = this.config.shiftingVolumePercentage / 100;
    const hornGain = this.config.hornVolumePercentage / 100;
    const masterGain = this.config.masterVolumePercentage / 100;

    const loadNorm = clamp(this.engineLoad / 180, 0, 1);
    const rpmNorm = clamp(this.currentRpm / MAX_RPM_UNITS, 0, 1);
    let timbreOpen = loadNorm * 0.72 + rpmNorm * 0.28;
    if (this.overRevActive) {
      timbreOpen = Math.max(timbreOpen, 0.96);
    } else if (this.jakeBrakeActive) {
      timbreOpen = Math.max(timbreOpen, 0.62);
    }
    const minCut = Math.max(100, this.config.lpfMinCutoffHz);
    const maxCut = Math.max(minCut + 100, this.config.lpfMaxCutoffHz);
    const lpfCutoffHz = minCut * Math.pow(maxCut / minCut, clamp(timbreOpen, 0, 1));

    return {
      engineState: this.engineState,
      engineRunning: isRunning,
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
      startGain,
      knockGain,
      wastegateGain,
      airBrakeGain,
      parkingBrakeGain,
      shiftingGain,
      jakeBrakeGain,
      hornGain,
      masterGain,
      startSeq: this.startSeq,
      wastegateSeq: this.wastegateSeq,
      airBrakeSeq: this.airBrakeSeq,
      parkingBrakeSeq: this.parkingBrakeSeq,
      shiftingSeq: this.shiftingSeq,
      hornActive: this.hornActive,
      jakeBrakeActive: this.jakeBrakeActive,
      jakeBrakeAuto: this.config.jakeBrakeAuto,
      gearboxMode: this.config.gearboxMode,
      currentGear: this.currentGear,
      gearRatios: [...this.config.gearRatios],
      virtualSpeed: this.virtualSpeed,
      displaySpeedKmh: this.virtualSpeed * VIRTUAL_SPEED_TO_KMH,
      clutchEngaged: this.clutchEngaged,
      shiftInProgress: this.shiftInProgress,
      shiftDirection: this.shiftDirection,
      overRevActive: this.overRevActive,
      knockInterval: this.config.dieselKnockInterval,
      knockCylinderMode: this.config.knockCylinderMode,
      knockAdaptiveFactor: this.config.dieselKnockAdaptiveVolumePercentage / 100,
      lpfEnabled: this.config.lpfEnabled,
      lpfCutoffHz,
      bitDepth: this.config.bitDepth,
      clipMode: this.config.clipMode,
      clipDrive: this.config.clipDrive
    };
  }
}
