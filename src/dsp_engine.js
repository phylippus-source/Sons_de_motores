/**
 * Núcleo DSP Clean-Room (Síntese DDS + interpolação linear + mixer + hard clipping).
 * Zero dependências de DOM ou Web Audio API e zero alocação dinâmica em `renderBlock`,
 * espelhando 1:1 o futuro código C++ em I2S/DMA no ESP32.
 */

function sampleInterpolated(samples, sampleCount, phase) {
  const idx0 = phase | 0;
  const frac = phase - idx0;
  const idx1 = idx0 + 1 < sampleCount ? idx0 + 1 : 0;
  const s0 = samples[idx0];
  const s1 = samples[idx1];
  return s0 + (s1 - s0) * frac;
}

function advanceLoopPhase(phase, phaseInc, sampleCount) {
  let next = phase + phaseInc;
  while (next >= sampleCount) {
    next -= sampleCount;
  }
  return next;
}

function validateWaveBuffer(samplesInt8, sampleRate, label) {
  if (!(samplesInt8 instanceof Int8Array) || samplesInt8.length === 0) {
    throw new TypeError(`${label}: esperado Int8Array não vazio.`);
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`${label}: sampleRate deve ser maior que zero.`);
  }
}

export class DieselDspEngine {
  constructor(outputSampleRate = 44100) {
    if (!Number.isFinite(outputSampleRate) || outputSampleRate <= 0) {
      throw new RangeError('outputSampleRate deve ser maior que zero.');
    }

    this.outputSampleRate = outputSampleRate;
    this.smoothCoeff = 1 - Math.exp(-1 / (0.005 * outputSampleRate));

    this.idleSamples = null;
    this.idleSampleCount = 0;
    this.idleSampleRate = 22050;
    this.idlePhase = 0;

    this.revSamples = null;
    this.revSampleCount = 0;
    this.revSampleRate = 22050;
    this.revPhase = 0;

    this.engineRunning = false;
    this.targetPlaybackRate = 1;
    this.currentPlaybackRate = 1;
    this.targetIdleGain = 0;
    this.currentIdleGain = 0;
    this.targetRevGain = 0;
    this.currentRevGain = 0;
    this.targetMasterGain = 0.8;
    this.currentMasterGain = 0.8;

    this.lastBlockStats = {
      peakAbs: 0,
      clipped: false,
      clipCount: 0
    };
  }

  setIdleBuffer(samplesInt8, sampleRate) {
    validateWaveBuffer(samplesInt8, sampleRate, 'Idle');
    this.idleSamples = samplesInt8;
    this.idleSampleCount = samplesInt8.length;
    this.idleSampleRate = sampleRate;
    this.idlePhase = 0;
  }

  setRevBuffer(samplesInt8, sampleRate) {
    validateWaveBuffer(samplesInt8, sampleRate, 'Rev');
    this.revSamples = samplesInt8;
    this.revSampleCount = samplesInt8.length;
    this.revSampleRate = sampleRate;
    this.revPhase = 0;
  }

  applyPhysicsState(state, immediate = false) {
    if (!state || typeof state !== 'object') {
      return;
    }

    this.engineRunning = Boolean(state.engineRunning);

    if (Number.isFinite(state.playbackRate) && state.playbackRate > 0) {
      this.targetPlaybackRate = state.playbackRate;
    }
    if (Number.isFinite(state.masterGain) && state.masterGain >= 0) {
      this.targetMasterGain = state.masterGain;
    }

    if (!this.engineRunning) {
      this.targetIdleGain = 0;
      this.targetRevGain = 0;
    } else {
      if (Number.isFinite(state.idleGain) && state.idleGain >= 0) {
        this.targetIdleGain = state.idleGain;
      }
      if (Number.isFinite(state.revGain) && state.revGain >= 0) {
        this.targetRevGain = state.revGain;
      }
    }

    if (immediate) {
      this.currentPlaybackRate = this.targetPlaybackRate;
      this.currentIdleGain = this.targetIdleGain;
      this.currentRevGain = this.targetRevGain;
      this.currentMasterGain = this.targetMasterGain;
    }
  }

  renderBlock(outputBuffer) {
    const frameCount = outputBuffer.length;
    const smooth = this.smoothCoeff;
    const outRate = this.outputSampleRate;

    const idleSamples = this.idleSamples;
    const idleCount = this.idleSampleCount;
    const idleBaseRatio = idleCount > 0 ? this.idleSampleRate / outRate : 0;

    const revSamples = this.revSamples;
    const revCount = this.revSampleCount;
    const revBaseRatio = revCount > 0 ? this.revSampleRate / outRate : 0;

    let playbackRate = this.currentPlaybackRate;
    let idleGain = this.currentIdleGain;
    let revGain = this.currentRevGain;
    let masterGain = this.currentMasterGain;
    let idlePhase = this.idlePhase;
    let revPhase = this.revPhase;

    let peakAbs = 0;
    let clipCount = 0;

    for (let i = 0; i < frameCount; i++) {
      playbackRate += (this.targetPlaybackRate - playbackRate) * smooth;
      idleGain += (this.targetIdleGain - idleGain) * smooth;
      revGain += (this.targetRevGain - revGain) * smooth;
      masterGain += (this.targetMasterGain - masterGain) * smooth;

      let idleSample = 0;
      if (idleCount > 0) {
        idleSample = sampleInterpolated(idleSamples, idleCount, idlePhase);
        idlePhase = advanceLoopPhase(idlePhase, idleBaseRatio * playbackRate, idleCount);
      }

      let revSample = 0;
      if (revCount > 0) {
        revSample = sampleInterpolated(revSamples, revCount, revPhase);
        revPhase = advanceLoopPhase(revPhase, revBaseRatio * playbackRate, revCount);
      }

      const engineMix = idleSample * idleGain + revSample * revGain;
      let normalized = (engineMix * 0.8 * masterGain) / 128.0;

      const absVal = normalized < 0 ? -normalized : normalized;
      if (absVal > peakAbs) {
        peakAbs = absVal;
      }

      if (normalized > 1.0) {
        normalized = 1.0;
        clipCount++;
      } else if (normalized < -1.0) {
        normalized = -1.0;
        clipCount++;
      }

      outputBuffer[i] = normalized;
    }

    this.currentPlaybackRate = playbackRate;
    this.currentIdleGain = idleGain;
    this.currentRevGain = revGain;
    this.currentMasterGain = masterGain;
    this.idlePhase = idlePhase;
    this.revPhase = revPhase;

    this.lastBlockStats.peakAbs = peakAbs;
    this.lastBlockStats.clipped = clipCount > 0;
    this.lastBlockStats.clipCount = clipCount;
    return this.lastBlockStats;
  }
}
