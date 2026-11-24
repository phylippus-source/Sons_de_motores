/**
 * Núcleo DSP Clean-Room (Síntese DDS + interpolação linear + eventos discretos em taxa fixa + proteção de pico).
 * Zero dependências de DOM ou Web Audio API e zero alocação dinâmica em `renderBlock`,
 * espelhando 1:1 o futuro código C++ em I2S/DMA no ESP32.
 */

function createChannelSlot() {
  return {
    samples: null,
    sampleCount: 0,
    sampleRate: 22050,
    phase: 0,
    playing: false,
    loopEnabled: false,
    loopBegin: 0,
    loopEnd: 0,
    targetGain: 0,
    currentGain: 0
  };
}

function sampleInterpolatedLoop(samples, sampleCount, phase) {
  const idx0 = phase | 0;
  const frac = phase - idx0;
  const idx1 = idx0 + 1 < sampleCount ? idx0 + 1 : 0;
  const s0 = samples[idx0];
  const s1 = samples[idx1];
  return s0 + (s1 - s0) * frac;
}

function sampleInterpolatedClamped(samples, sampleCount, phase) {
  const idx0 = phase | 0;
  const frac = phase - idx0;
  const idx1 = idx0 + 1 < sampleCount ? idx0 + 1 : idx0;
  const s0 = samples[idx0];
  const s1 = samples[idx1];
  return s0 + (s1 - s0) * frac;
}

function sampleInterpolatedHorn(ch, activeLoop) {
  const idx0 = ch.phase | 0;
  const frac = ch.phase - idx0;
  let idx1 = idx0 + 1;
  if (activeLoop && ch.loopEnabled && idx1 >= ch.loopEnd) {
    idx1 = ch.loopBegin;
  } else if (idx1 >= ch.sampleCount) {
    idx1 = idx0;
  }
  const s0 = ch.samples[idx0];
  const s1 = ch.samples[idx1];
  return s0 + (s1 - s0) * frac;
}

function stepOneShotChannel(ch, phaseInc) {
  if (!ch.playing || ch.sampleCount === 0) {
    return 0;
  }
  const sample = sampleInterpolatedClamped(ch.samples, ch.sampleCount, ch.phase);
  const nextPhase = ch.phase + phaseInc;
  if (nextPhase >= ch.sampleCount - 1) {
    ch.playing = false;
    ch.phase = 0;
  } else {
    ch.phase = nextPhase;
  }
  return sample;
}

function validateWaveBuffer(samplesInt8, sampleRate, label) {
  if (!(samplesInt8 instanceof Int8Array) || samplesInt8.length === 0) {
    throw new TypeError(`${label}: esperado Int8Array não vazio.`);
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`${label}: sampleRate deve ser maior que zero.`);
  }
}

export function hardClipSample(x) {
  if (x > 1.0) return 1.0;
  if (x < -1.0) return -1.0;
  return x;
}

/**
 * Aproximação racional Padé de tanh(x), contínua em C1 e portável 1:1 para C++ ESP32 sem exp().
 */
export function softClipSample(x) {
  if (x >= 3.0) return 1.0;
  if (x <= -3.0) return -1.0;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

/**
 * Calcula coeficiente alpha de filtro passa-baixa IIR de 1ª ordem (aplicado em cascata 2 polos).
 */
export function computeLpfAlpha(cutoffHz, sampleRate) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return 1.0;
  }
  const maxHz = sampleRate * 0.45;
  const safeHz = Number.isFinite(cutoffHz)
    ? Math.max(20, Math.min(cutoffHz, maxHz))
    : maxHz;
  const alpha = 1 - Math.exp((-2 * Math.PI * safeHz) / sampleRate);
  return Math.max(0.001, Math.min(1.0, alpha));
}

/**
 * Quantiza amostra normalizada em [-1, 1] simulando DAC 8-bit interno ou I2S 16-bit (MAX98357A).
 */
export function quantizeSample(sample, bitDepth = 16) {
  const clamped = hardClipSample(sample);
  const levels = bitDepth === 8 ? 128 : 32768;
  return hardClipSample(Math.round(clamped * levels) / levels);
}

/**
 * Calcula ganho adaptativo por pulso de ignição conforme arquitetura de cilindros (src.ino 1225-1288).
 */
export function computeKnockCylinderGain(cylinderIndex, mode, adaptiveFactor) {
  switch (mode) {
    case 'V8':
      return cylinderIndex === 4 || cylinderIndex === 8 ? 1.0 : adaptiveFactor;
    case 'V8_468':
      return cylinderIndex === 1 ||
        cylinderIndex === 5 ||
        cylinderIndex === 9 ||
        cylinderIndex === 13
        ? 1.0
        : adaptiveFactor;
    case 'R6':
      return cylinderIndex === 6 ? 1.0 : adaptiveFactor;
    case 'R6_2':
      return cylinderIndex === 3 || cylinderIndex === 6 ? 1.0 : adaptiveFactor;
    case 'V2':
      return cylinderIndex === 1 || cylinderIndex === 2 ? 1.0 : adaptiveFactor;
    case 'FLAT':
    default:
      return 1.0;
  }
}

export class DieselDspEngine {
  constructor(outputSampleRate = 44100) {
    if (!Number.isFinite(outputSampleRate) || outputSampleRate <= 0) {
      throw new RangeError('outputSampleRate deve ser maior que zero.');
    }

    this.outputSampleRate = outputSampleRate;
    this.smoothCoeff = 1 - Math.exp(-1 / (0.005 * outputSampleRate));

    this.channels = {
      idle: createChannelSlot(),
      rev: createChannelSlot(),
      start: createChannelSlot(),
      knock: createChannelSlot(),
      wastegate: createChannelSlot(),
      airBrake: createChannelSlot(),
      parkingBrake: createChannelSlot(),
      shifting: createChannelSlot(),
      jakeBrake: createChannelSlot(),
      horn: createChannelSlot()
    };

    this.engineState = 'OFF';
    this.engineRunning = false;
    this.targetPlaybackRate = 1;
    this.currentPlaybackRate = 1;
    this.targetMasterGain = 0.8;
    this.currentMasterGain = 0.8;

    this.knockInterval = 8;
    this.knockCylinderMode = 'V8';
    this.knockAdaptiveFactor = 0.3;
    this.lastKnockPhase = 0;
    this.knockCylinder = 1;
    this.activeKnockScale = 0;

    this.hornActive = false;
    this.targetJakeMix = 0;
    this.currentJakeMix = 0;

    this.lpfEnabled = false;
    this.lpfCutoffHz = 7500;
    this.targetLpfAlpha = 1.0;
    this.currentLpfAlpha = 1.0;
    this.lpfStage1 = 0;
    this.lpfStage2 = 0;

    this.bitDepth = 16;

    this.clipMode = 'hard';
    this.targetClipDrive = 1.0;
    this.currentClipDrive = 1.0;

    this.lastStartSeq = 0;
    this.lastWastegateSeq = 0;
    this.lastAirBrakeSeq = 0;
    this.lastParkingBrakeSeq = 0;
    this.lastShiftingSeq = 0;

    this.activeSounds = {
      start: false,
      idle: false,
      rev: false,
      knock: false,
      wastegate: false,
      airBrake: false,
      parkingBrake: false,
      shifting: false,
      jakeBrake: false,
      horn: false
    };

    this.lastBlockStats = {
      peakAbs: 0,
      postClipPeakAbs: 0,
      quantErrorRms: 0,
      lpfCutoffHz: 7500,
      bitDepth: 16,
      clipped: false,
      clipCount: 0,
      knockTriggersInBlock: 0,
      activeSounds: this.activeSounds
    };
  }

  setChannelBuffer(channel, samplesInt8, sampleRate, loopMeta = null) {
    const slot = this.channels[channel];
    if (!slot) {
      throw new Error(`Canal desconhecido: "${channel}".`);
    }
    validateWaveBuffer(samplesInt8, sampleRate, channel);

    slot.samples = samplesInt8;
    slot.sampleCount = samplesInt8.length;
    slot.sampleRate = sampleRate;
    slot.phase = 0;
    slot.playing = false;

    if (
      loopMeta &&
      loopMeta.loopEnabled &&
      Number.isFinite(loopMeta.loopBegin) &&
      Number.isFinite(loopMeta.loopEnd) &&
      loopMeta.loopBegin >= 0 &&
      loopMeta.loopEnd > loopMeta.loopBegin &&
      loopMeta.loopEnd < samplesInt8.length
    ) {
      slot.loopEnabled = true;
      slot.loopBegin = loopMeta.loopBegin;
      slot.loopEnd = loopMeta.loopEnd;
    } else {
      slot.loopEnabled = false;
      slot.loopBegin = 0;
      slot.loopEnd = 0;
    }

    if (channel === 'idle') {
      this.lastKnockPhase = 0;
      this.knockCylinder = 1;
    }
  }

  setIdleBuffer(samplesInt8, sampleRate) {
    this.setChannelBuffer('idle', samplesInt8, sampleRate);
  }

  setRevBuffer(samplesInt8, sampleRate) {
    this.setChannelBuffer('rev', samplesInt8, sampleRate);
  }

  applyPhysicsState(state, immediate = false) {
    if (!state || typeof state !== 'object') {
      return;
    }

    const nextEngineState =
      typeof state.engineState === 'string'
        ? state.engineState
        : state.engineRunning
          ? 'RUNNING'
          : 'OFF';

    if (nextEngineState === 'RUNNING' && this.engineState !== 'RUNNING') {
      this.lastKnockPhase = 0;
      this.knockCylinder = 1;
    }
    this.engineState = nextEngineState;
    this.engineRunning = nextEngineState === 'RUNNING';

    if (this.engineState !== 'STARTING') {
      this.channels.start.playing = false;
      this.channels.start.phase = 0;
    }

    if (Number.isFinite(state.playbackRate) && state.playbackRate > 0) {
      this.targetPlaybackRate = state.playbackRate;
    }
    if (Number.isFinite(state.masterGain) && state.masterGain >= 0) {
      this.targetMasterGain = state.masterGain;
    }

    const activeMotorGain =
      this.engineState === 'RUNNING' || this.engineState === 'STOPPING';
    if (!activeMotorGain) {
      this.channels.idle.targetGain = 0;
      this.channels.rev.targetGain = 0;
    } else {
      if (Number.isFinite(state.idleGain) && state.idleGain >= 0) {
        this.channels.idle.targetGain = state.idleGain;
      }
      if (Number.isFinite(state.revGain) && state.revGain >= 0) {
        this.channels.rev.targetGain = state.revGain;
      }
    }

    if (Number.isFinite(state.startGain) && state.startGain >= 0) {
      this.channels.start.targetGain = state.startGain;
    }
    if (Number.isFinite(state.knockGain) && state.knockGain >= 0) {
      this.channels.knock.targetGain = this.engineState === 'RUNNING' ? state.knockGain : 0;
    } else if (this.engineState !== 'RUNNING') {
      this.channels.knock.targetGain = 0;
    }
    if (Number.isFinite(state.wastegateGain) && state.wastegateGain >= 0) {
      this.channels.wastegate.targetGain = state.wastegateGain;
    }
    if (Number.isFinite(state.airBrakeGain) && state.airBrakeGain >= 0) {
      this.channels.airBrake.targetGain = state.airBrakeGain;
    }
    if (Number.isFinite(state.parkingBrakeGain) && state.parkingBrakeGain >= 0) {
      this.channels.parkingBrake.targetGain = state.parkingBrakeGain;
    }
    if (Number.isFinite(state.shiftingGain) && state.shiftingGain >= 0) {
      this.channels.shifting.targetGain = state.shiftingGain;
    }
    if (Number.isFinite(state.jakeBrakeGain) && state.jakeBrakeGain >= 0) {
      this.channels.jakeBrake.targetGain = state.jakeBrakeGain;
    }
    if (Number.isFinite(state.hornGain) && state.hornGain >= 0) {
      this.channels.horn.targetGain = state.hornGain;
    }

    if (typeof state.jakeBrakeActive === 'boolean') {
      this.targetJakeMix =
        state.jakeBrakeActive && this.engineState === 'RUNNING' ? 1.0 : 0.0;
    } else if (this.engineState !== 'RUNNING') {
      this.targetJakeMix = 0.0;
    }

    if (typeof state.lpfEnabled === 'boolean') {
      this.lpfEnabled = state.lpfEnabled;
    }
    if (Number.isFinite(state.lpfCutoffHz) && state.lpfCutoffHz > 0) {
      this.lpfCutoffHz = state.lpfCutoffHz;
      this.targetLpfAlpha = computeLpfAlpha(state.lpfCutoffHz, this.outputSampleRate);
    }
    if (state.bitDepth === 8 || state.bitDepth === 16) {
      this.bitDepth = state.bitDepth;
    }

    if (Number.isFinite(state.knockInterval) && state.knockInterval >= 1) {
      this.knockInterval = Math.max(1, Math.round(state.knockInterval));
    }
    if (typeof state.knockCylinderMode === 'string') {
      this.knockCylinderMode = state.knockCylinderMode;
    }
    if (Number.isFinite(state.knockAdaptiveFactor)) {
      this.knockAdaptiveFactor = Math.max(0, Math.min(1, state.knockAdaptiveFactor));
    }

    if (state.clipMode === 'hard' || state.clipMode === 'soft') {
      this.clipMode = state.clipMode;
    }
    if (Number.isFinite(state.clipDrive) && state.clipDrive > 0) {
      this.targetClipDrive = state.clipDrive;
    }

    if (Number.isFinite(state.startSeq) && state.startSeq > this.lastStartSeq) {
      this.lastStartSeq = state.startSeq;
      if (this.channels.start.sampleCount > 0) {
        this.channels.start.phase = 0;
        this.channels.start.playing = true;
      }
    }
    if (Number.isFinite(state.wastegateSeq) && state.wastegateSeq > this.lastWastegateSeq) {
      this.lastWastegateSeq = state.wastegateSeq;
      if (this.channels.wastegate.sampleCount > 0) {
        this.channels.wastegate.phase = 0;
        this.channels.wastegate.playing = true;
      }
    }
    if (Number.isFinite(state.airBrakeSeq) && state.airBrakeSeq > this.lastAirBrakeSeq) {
      this.lastAirBrakeSeq = state.airBrakeSeq;
      if (this.channels.airBrake.sampleCount > 0) {
        this.channels.airBrake.phase = 0;
        this.channels.airBrake.playing = true;
      }
    }
    if (
      Number.isFinite(state.parkingBrakeSeq) &&
      state.parkingBrakeSeq > this.lastParkingBrakeSeq
    ) {
      this.lastParkingBrakeSeq = state.parkingBrakeSeq;
      if (this.channels.parkingBrake.sampleCount > 0) {
        this.channels.parkingBrake.phase = 0;
        this.channels.parkingBrake.playing = true;
      }
    }
    if (Number.isFinite(state.shiftingSeq) && state.shiftingSeq > this.lastShiftingSeq) {
      this.lastShiftingSeq = state.shiftingSeq;
      if (this.channels.shifting.sampleCount > 0) {
        this.channels.shifting.phase = 0;
        this.channels.shifting.playing = true;
      }
    }

    const nextHornActive = Boolean(state.hornActive);
    if (nextHornActive && !this.hornActive && this.channels.horn.sampleCount > 0) {
      this.channels.horn.phase = 0;
      this.channels.horn.playing = true;
    }
    this.hornActive = nextHornActive;

    if (immediate) {
      this.currentPlaybackRate = this.targetPlaybackRate;
      this.currentMasterGain = this.targetMasterGain;
      this.currentClipDrive = this.targetClipDrive;
      this.currentJakeMix = this.targetJakeMix;
      this.currentLpfAlpha = this.targetLpfAlpha;
      this.channels.idle.currentGain = this.channels.idle.targetGain;
      this.channels.rev.currentGain = this.channels.rev.targetGain;
      this.channels.start.currentGain = this.channels.start.targetGain;
      this.channels.knock.currentGain = this.channels.knock.targetGain;
      this.channels.wastegate.currentGain = this.channels.wastegate.targetGain;
      this.channels.airBrake.currentGain = this.channels.airBrake.targetGain;
      this.channels.parkingBrake.currentGain = this.channels.parkingBrake.targetGain;
      this.channels.shifting.currentGain = this.channels.shifting.targetGain;
      this.channels.jakeBrake.currentGain = this.channels.jakeBrake.targetGain;
      this.channels.horn.currentGain = this.channels.horn.targetGain;
      if (this.engineState === 'OFF') {
        this.lpfStage1 = 0;
        this.lpfStage2 = 0;
      }
    }
  }

  renderBlock(outputBuffer) {
    const frameCount = outputBuffer.length;
    const smooth = this.smoothCoeff;
    const outRate = this.outputSampleRate;

    const idleCh = this.channels.idle;
    const revCh = this.channels.rev;
    const startCh = this.channels.start;
    const knockCh = this.channels.knock;
    const wastegateCh = this.channels.wastegate;
    const airBrakeCh = this.channels.airBrake;
    const parkingBrakeCh = this.channels.parkingBrake;
    const shiftingCh = this.channels.shifting;
    const jakeCh = this.channels.jakeBrake;
    const hornCh = this.channels.horn;

    const idleCount = idleCh.sampleCount;
    const idleBaseRatio = idleCount > 0 ? idleCh.sampleRate / outRate : 0;
    const revCount = revCh.sampleCount;
    const revBaseRatio = revCount > 0 ? revCh.sampleRate / outRate : 0;
    const jakeCount = jakeCh.sampleCount;
    const jakeBaseRatio = jakeCount > 0 ? jakeCh.sampleRate / outRate : 0;

    const startInc = startCh.sampleCount > 0 ? startCh.sampleRate / outRate : 0;
    const knockInc = knockCh.sampleCount > 0 ? knockCh.sampleRate / outRate : 0;
    const wastegateInc = wastegateCh.sampleCount > 0 ? wastegateCh.sampleRate / outRate : 0;
    const airBrakeInc = airBrakeCh.sampleCount > 0 ? airBrakeCh.sampleRate / outRate : 0;
    const parkingBrakeInc =
      parkingBrakeCh.sampleCount > 0 ? parkingBrakeCh.sampleRate / outRate : 0;
    const shiftingInc = shiftingCh.sampleCount > 0 ? shiftingCh.sampleRate / outRate : 0;
    const hornInc = hornCh.sampleCount > 0 ? hornCh.sampleRate / outRate : 0;

    const isStarting = this.engineState === 'STARTING';
    const isRunning = this.engineState === 'RUNNING';
    const isStopping = this.engineState === 'STOPPING';
    const useSoftClip = this.clipMode === 'soft';
    const lpfEnabled = this.lpfEnabled;
    const bitDepth = this.bitDepth;

    const knockStep = idleCount > 0 ? idleCount / this.knockInterval : 0;

    let playbackRate = this.currentPlaybackRate;
    let masterGain = this.currentMasterGain;
    let clipDrive = this.currentClipDrive;
    let jakeMix = this.currentJakeMix;
    let lpfAlpha = this.currentLpfAlpha;
    let lpfStage1 = this.lpfStage1;
    let lpfStage2 = this.lpfStage2;

    let idleGain = idleCh.currentGain;
    let revGain = revCh.currentGain;
    let jakeGain = jakeCh.currentGain;
    let idlePhase = idleCh.phase;
    let revPhase = revCh.phase;
    let jakePhase = jakeCh.phase;

    let peakAbs = 0;
    let postClipPeakAbs = 0;
    let sumQuantErrSq = 0;
    let clipCount = 0;
    let knockTriggersInBlock = 0;

    let hasStart = false;
    let hasIdle = false;
    let hasRev = false;
    let hasKnock = false;
    let hasWastegate = false;
    let hasAirBrake = false;
    let hasParkingBrake = false;
    let hasShifting = false;
    let hasJakeBrake = false;
    let hasHorn = false;

    for (let i = 0; i < frameCount; i++) {
      playbackRate += (this.targetPlaybackRate - playbackRate) * smooth;
      masterGain += (this.targetMasterGain - masterGain) * smooth;
      clipDrive += (this.targetClipDrive - clipDrive) * smooth;
      jakeMix += (this.targetJakeMix - jakeMix) * smooth;
      lpfAlpha += (this.targetLpfAlpha - lpfAlpha) * smooth;

      idleGain += (idleCh.targetGain - idleGain) * smooth;
      revGain += (revCh.targetGain - revGain) * smooth;
      jakeGain += (jakeCh.targetGain - jakeGain) * smooth;
      startCh.currentGain += (startCh.targetGain - startCh.currentGain) * smooth;
      knockCh.currentGain += (knockCh.targetGain - knockCh.currentGain) * smooth;
      wastegateCh.currentGain += (wastegateCh.targetGain - wastegateCh.currentGain) * smooth;
      airBrakeCh.currentGain += (airBrakeCh.targetGain - airBrakeCh.currentGain) * smooth;
      parkingBrakeCh.currentGain +=
        (parkingBrakeCh.targetGain - parkingBrakeCh.currentGain) * smooth;
      shiftingCh.currentGain += (shiftingCh.targetGain - shiftingCh.currentGain) * smooth;
      hornCh.currentGain += (hornCh.targetGain - hornCh.currentGain) * smooth;

      let startSample = 0;
      let motorBaseSample = 0;

      if (isStarting) {
        if (startCh.playing) {
          startSample = stepOneShotChannel(startCh, startInc) * startCh.currentGain;
          hasStart = true;
        }
      } else if (isRunning || isStopping) {
        let idleSample = 0;
        let revSample = 0;
        let jakeSample = 0;

        if (idleCount > 0) {
          idleSample = sampleInterpolatedLoop(idleCh.samples, idleCount, idlePhase) * idleGain;
          if (idleGain > 0.001 && jakeMix < 0.99) {
            hasIdle = true;
          }

          let nextIdlePhase = idlePhase + idleBaseRatio * playbackRate;
          let wrapped = false;
          while (nextIdlePhase >= idleCount) {
            nextIdlePhase -= idleCount;
            wrapped = true;
          }
          idlePhase = nextIdlePhase;

          if (isRunning && knockStep > 0 && jakeMix < 0.5) {
            let knockTriggered = false;
            if (wrapped) {
              this.lastKnockPhase = 0;
              this.knockCylinder = 1;
              knockTriggered = true;
            } else if (idlePhase - this.lastKnockPhase >= knockStep) {
              this.lastKnockPhase += knockStep;
              this.knockCylinder++;
              knockTriggered = true;
            }

            if (knockTriggered && knockCh.sampleCount > 0 && knockCh.currentGain > 0.001) {
              knockCh.phase = 0;
              knockCh.playing = true;
              const cylGain = computeKnockCylinderGain(
                this.knockCylinder,
                this.knockCylinderMode,
                this.knockAdaptiveFactor
              );
              this.activeKnockScale = knockCh.currentGain * cylGain;
              knockTriggersInBlock++;
            }
          }
        }

        if (isRunning && revCount > 0) {
          revSample = sampleInterpolatedLoop(revCh.samples, revCount, revPhase) * revGain;
          if (revGain > 0.001 && jakeMix < 0.99) {
            hasRev = true;
          }
          let nextRevPhase = revPhase + revBaseRatio * playbackRate;
          while (nextRevPhase >= revCount) {
            nextRevPhase -= revCount;
          }
          revPhase = nextRevPhase;
        }

        if (isRunning && jakeCount > 0 && jakeMix > 0.001) {
          jakeSample = sampleInterpolatedLoop(jakeCh.samples, jakeCount, jakePhase) * jakeGain;
          if (jakeGain > 0.001) {
            hasJakeBrake = true;
          }
          let nextJakePhase = jakePhase + jakeBaseRatio * playbackRate;
          while (nextJakePhase >= jakeCount) {
            nextJakePhase -= jakeCount;
          }
          jakePhase = nextJakePhase;
        }

        if (jakeCount > 0) {
          motorBaseSample = (idleSample + revSample) * (1 - jakeMix) + jakeSample * jakeMix;
        } else {
          motorBaseSample = idleSample + revSample;
        }
      }

      let knockSample = 0;
      if (knockCh.playing && knockCh.sampleCount > 0) {
        knockSample = stepOneShotChannel(knockCh, knockInc) * this.activeKnockScale;
        hasKnock = true;
      }

      let wastegateSample = 0;
      if (wastegateCh.playing && wastegateCh.sampleCount > 0) {
        wastegateSample = stepOneShotChannel(wastegateCh, wastegateInc) * wastegateCh.currentGain;
        hasWastegate = true;
      }

      let airBrakeSample = 0;
      if (airBrakeCh.playing && airBrakeCh.sampleCount > 0) {
        airBrakeSample = stepOneShotChannel(airBrakeCh, airBrakeInc) * airBrakeCh.currentGain;
        hasAirBrake = true;
      }

      let parkingBrakeSample = 0;
      if (parkingBrakeCh.playing && parkingBrakeCh.sampleCount > 0) {
        parkingBrakeSample =
          stepOneShotChannel(parkingBrakeCh, parkingBrakeInc) * parkingBrakeCh.currentGain;
        hasParkingBrake = true;
      }

      let shiftingSample = 0;
      if (shiftingCh.playing && shiftingCh.sampleCount > 0) {
        shiftingSample = stepOneShotChannel(shiftingCh, shiftingInc) * shiftingCh.currentGain;
        hasShifting = true;
      }

      let hornSample = 0;
      if (hornCh.playing && hornCh.sampleCount > 0) {
        const activeLoop = hornCh.loopEnabled && this.hornActive;
        hornSample = sampleInterpolatedHorn(hornCh, activeLoop) * hornCh.currentGain;
        hasHorn = true;

        let nextHornPhase = hornCh.phase + hornInc;
        if (activeLoop) {
          const loopLen = hornCh.loopEnd - hornCh.loopBegin;
          while (nextHornPhase >= hornCh.loopEnd) {
            nextHornPhase -= loopLen;
          }
          hornCh.phase = nextHornPhase;
        } else if (nextHornPhase >= hornCh.sampleCount - 1) {
          hornCh.playing = false;
          hornCh.phase = 0;
        } else {
          hornCh.phase = nextHornPhase;
        }
      }

      const engineBus = (startSample + motorBaseSample) * 0.8;
      const hornBus = hornSample * 0.8;
      const knockBus = knockSample * 0.2;
      let filteredMotorPath = engineBus + knockBus;

      if (lpfEnabled) {
        lpfStage1 += lpfAlpha * (filteredMotorPath - lpfStage1);
        lpfStage2 += lpfAlpha * (lpfStage1 - lpfStage2);
        filteredMotorPath = lpfStage2;
      } else {
        lpfStage1 = filteredMotorPath;
        lpfStage2 = filteredMotorPath;
      }

      const eventBus =
        wastegateSample * 0.5 + (airBrakeSample + parkingBrakeSample + shiftingSample) * 0.65;

      const preClip =
        ((filteredMotorPath + hornBus + eventBus) * masterGain * clipDrive) / 128.0;
      const absPre = preClip < 0 ? -preClip : preClip;
      if (absPre > peakAbs) {
        peakAbs = absPre;
      }
      if (absPre > 1.0) {
        clipCount++;
      }

      const clippedSample = useSoftClip ? softClipSample(preClip) : hardClipSample(preClip);
      const outSample = quantizeSample(clippedSample, bitDepth);
      const qErr = outSample - clippedSample;
      sumQuantErrSq += qErr * qErr;

      const absOut = outSample < 0 ? -outSample : outSample;
      if (absOut > postClipPeakAbs) {
        postClipPeakAbs = absOut;
      }

      outputBuffer[i] = outSample;
    }

    this.currentPlaybackRate = playbackRate;
    this.currentMasterGain = masterGain;
    this.currentClipDrive = clipDrive;
    this.currentJakeMix = jakeMix;
    this.currentLpfAlpha = lpfAlpha;
    this.lpfStage1 = lpfStage1;
    this.lpfStage2 = lpfStage2;

    idleCh.currentGain = idleGain;
    revCh.currentGain = revGain;
    jakeCh.currentGain = jakeGain;
    idleCh.phase = idlePhase;
    revCh.phase = revPhase;
    jakeCh.phase = jakePhase;

    this.activeSounds.start = hasStart;
    this.activeSounds.idle = hasIdle;
    this.activeSounds.rev = hasRev;
    this.activeSounds.knock = hasKnock;
    this.activeSounds.wastegate = hasWastegate;
    this.activeSounds.airBrake = hasAirBrake;
    this.activeSounds.parkingBrake = hasParkingBrake;
    this.activeSounds.shifting = hasShifting;
    this.activeSounds.jakeBrake = hasJakeBrake;
    this.activeSounds.horn = hasHorn;

    this.lastBlockStats.peakAbs = peakAbs;
    this.lastBlockStats.postClipPeakAbs = postClipPeakAbs;
    this.lastBlockStats.quantErrorRms = frameCount > 0 ? Math.sqrt(sumQuantErrSq / frameCount) : 0;
    this.lastBlockStats.lpfCutoffHz = this.lpfCutoffHz;
    this.lastBlockStats.bitDepth = bitDepth;
    this.lastBlockStats.clipped = clipCount > 0;
    this.lastBlockStats.clipCount = clipCount;
    this.lastBlockStats.knockTriggersInBlock = knockTriggersInBlock;
    return this.lastBlockStats;
  }
}
