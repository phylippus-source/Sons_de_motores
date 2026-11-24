/**
 * Física do Motor Diesel (Clean-Room espelhando mapThrottle, curves.h, engineMassSimulation e máquina de estados).
 * Zero dependências de DOM ou Web Audio API para portabilidade 1:1 em C++ no ESP32.
 */

export const MIN_RPM_UNITS = 0;
export const MAX_RPM_UNITS = 500;
export const REFERENCE_TICK_SECONDS = 0.002;
export const THROTTLE_FADER_TICK_SECONDS = 0.0005;

export const ENGINE_STATE = Object.freeze({
  OFF: 'OFF',
  STARTING: 'STARTING',
  RUNNING: 'RUNNING',
  STOPPING: 'STOPPING',
  PARKING_BRAKE: 'PARKING_BRAKE'
});

export const KNOCK_CYLINDER_MODES = Object.freeze([
  'V8',
  'V8_468',
  'R6',
  'R6_2',
  'V2',
  'FLAT'
]);

const VALID_ENGINE_STATES = new Set(Object.values(ENGINE_STATE));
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
  clipDrive: 1.0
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
  constructor(config = {}, options = {}) {
    this.config = { ...DEFAULT_ENGINE_CONFIG };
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
    this.hornActive = false;

    this.wastegateCooldownRemaining = 0;
    this.recentThrottlePeak = 0;
    this.wastegateLatchedFactor = 1.0;

    this.updateConfig(config);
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

    return { ...this.config };
  }

  setEventDurations({ startSeconds, parkingBrakeSeconds } = {}) {
    if (Number.isFinite(startSeconds) && startSeconds > 0) {
      this.startDurationSeconds = clamp(startSeconds, 0.05, 15);
    }
    if (Number.isFinite(parkingBrakeSeconds) && parkingBrakeSeconds > 0) {
      this.parkingBrakeDurationSeconds = clamp(parkingBrakeSeconds, 0.05, 15);
    }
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
    this.recentThrottlePeak = 0;
    this.wastegateCooldownRemaining = 0;
    this.hornActive = false;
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
      return this.getState();
    }

    // ENGINE_STATE.RUNNING
    this.targetRpm = reMap(CURVE_LINEAR_HEAVY_TRUCK, this.currentThrottle);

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

    this.engineLoad = clamp(this.currentThrottle - this.currentRpm, 0, 180);

    // Wastegate automático em queda brusca de acelerador (src.ino linha 3998)
    if (this.wastegateCooldownRemaining > 0) {
      this.wastegateCooldownRemaining = Math.max(0, this.wastegateCooldownRemaining - dt);
    }
    this.recentThrottlePeak = Math.max(
      this.currentThrottle,
      this.recentThrottlePeak - dt * 65
    );
    if (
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
      const throttleDependentIdlePct = linearMap(
        this.currentThrottleFaded,
        0,
        MAX_RPM_UNITS,
        this.config.engineIdleVolumePercentage,
        this.config.fullThrottleVolumePercentage
      );
      const throttleDependentRevPct = linearMap(
        this.currentThrottleFaded,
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
    if (isRunning) {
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

    const wastegateGain =
      (this.config.wastegateVolumePercentage / 100) * this.wastegateLatchedFactor;

    const airBrakeGain = this.config.brakeVolumePercentage / 100;
    const parkingBrakeGain = this.config.parkingBrakeVolumePercentage / 100;
    const hornGain = this.config.hornVolumePercentage / 100;
    const masterGain = this.config.masterVolumePercentage / 100;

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
      hornGain,
      masterGain,
      startSeq: this.startSeq,
      wastegateSeq: this.wastegateSeq,
      airBrakeSeq: this.airBrakeSeq,
      parkingBrakeSeq: this.parkingBrakeSeq,
      hornActive: this.hornActive,
      knockInterval: this.config.dieselKnockInterval,
      knockCylinderMode: this.config.knockCylinderMode,
      knockAdaptiveFactor: this.config.dieselKnockAdaptiveVolumePercentage / 100,
      clipMode: this.config.clipMode,
      clipDrive: this.config.clipDrive
    };
  }
}
