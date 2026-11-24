import { DieselDspEngine } from './dsp_engine.js?v=3.0';

/**
 * Adaptador AudioWorkletProcessor do simulador Clean-Room.
 * Processa blocos fixos (espelho de DMA I2S) na thread de áudio dedicada sem alocações.
 */
class DieselWorkletProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = new DieselDspEngine(sampleRate);

    this.scopeSize = 512;
    this.scopeRing = new Float32Array(this.scopeSize);
    this.scopeSnapshot = new Float32Array(this.scopeSize);
    this.scopeWritePos = 0;
    this.blocksSinceScopeSend = 0;
    this.scopeSendIntervalBlocks = Math.max(4, Math.round(sampleRate / 128 / 30));

    this.accumulatedPeak = 0;
    this.accumulatedPostPeak = 0;
    this.accumulatedQuantErrMax = 0;
    this.accumulatedClipped = false;
    this.accumulatedClipCount = 0;
    this.accumulatedActiveSounds = {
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

    this.port.onmessage = (event) => {
      this.handleMessage(event.data);
    };
  }

  handleMessage(message) {
    if (!message || typeof message !== 'object') {
      return;
    }

    if (message.type === 'loadBuffer') {
      const samples = new Int8Array(message.samples);
      this.engine.setChannelBuffer(message.channel, samples, message.sampleRate, {
        loopEnabled: Boolean(message.loopEnabled),
        loopBegin: message.loopBegin,
        loopEnd: message.loopEnd
      });
      return;
    }

    if (message.type === 'physicsState') {
      this.engine.applyPhysicsState(message.state, Boolean(message.immediate));
    }
  }

  pushScopeBlock(channelData) {
    const ring = this.scopeRing;
    const size = this.scopeSize;
    let pos = this.scopeWritePos;

    for (let i = 0; i < channelData.length; i++) {
      ring[pos] = channelData[i];
      pos++;
      if (pos >= size) {
        pos = 0;
      }
    }

    this.scopeWritePos = pos;
  }

  publishTelemetry(blockSize) {
    const ring = this.scopeRing;
    const snapshot = this.scopeSnapshot;
    const size = this.scopeSize;
    const start = this.scopeWritePos;
    const tailLen = size - start;

    for (let i = 0; i < tailLen; i++) {
      snapshot[i] = ring[start + i];
    }
    for (let i = 0; i < start; i++) {
      snapshot[tailLen + i] = ring[i];
    }

    this.port.postMessage({
      type: 'telemetry',
      waveform: snapshot,
      peakAbs: this.accumulatedPeak,
      postClipPeakAbs: this.accumulatedPostPeak,
      quantErrorRms: this.accumulatedQuantErrMax,
      clipped: this.accumulatedClipped,
      clipCount: this.accumulatedClipCount,
      activeSounds: this.accumulatedActiveSounds,
      sampleRate,
      blockSize
    });

    this.blocksSinceScopeSend = 0;
    this.accumulatedPeak = 0;
    this.accumulatedPostPeak = 0;
    this.accumulatedQuantErrMax = 0;
    this.accumulatedClipped = false;
    this.accumulatedClipCount = 0;
    this.accumulatedActiveSounds.start = false;
    this.accumulatedActiveSounds.idle = false;
    this.accumulatedActiveSounds.rev = false;
    this.accumulatedActiveSounds.knock = false;
    this.accumulatedActiveSounds.wastegate = false;
    this.accumulatedActiveSounds.airBrake = false;
    this.accumulatedActiveSounds.parkingBrake = false;
    this.accumulatedActiveSounds.shifting = false;
    this.accumulatedActiveSounds.jakeBrake = false;
    this.accumulatedActiveSounds.horn = false;
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) {
      return true;
    }

    const ch0 = output[0];
    const stats = this.engine.renderBlock(ch0);

    for (let ch = 1; ch < output.length; ch++) {
      output[ch].set(ch0);
    }

    this.pushScopeBlock(ch0);
    if (stats.peakAbs > this.accumulatedPeak) {
      this.accumulatedPeak = stats.peakAbs;
    }
    if (stats.postClipPeakAbs > this.accumulatedPostPeak) {
      this.accumulatedPostPeak = stats.postClipPeakAbs;
    }
    if (stats.quantErrorRms > this.accumulatedQuantErrMax) {
      this.accumulatedQuantErrMax = stats.quantErrorRms;
    }
    if (stats.clipped) {
      this.accumulatedClipped = true;
    }
    this.accumulatedClipCount += stats.clipCount;

    const act = stats.activeSounds;
    const acc = this.accumulatedActiveSounds;
    if (act.start) acc.start = true;
    if (act.idle) acc.idle = true;
    if (act.rev) acc.rev = true;
    if (act.knock) acc.knock = true;
    if (act.wastegate) acc.wastegate = true;
    if (act.airBrake) acc.airBrake = true;
    if (act.parkingBrake) acc.parkingBrake = true;
    if (act.shifting) acc.shifting = true;
    if (act.jakeBrake) acc.jakeBrake = true;
    if (act.horn) acc.horn = true;

    this.blocksSinceScopeSend++;
    if (this.blocksSinceScopeSend >= this.scopeSendIntervalBlocks) {
      this.publishTelemetry(ch0.length);
    }

    return true;
  }
}

registerProcessor('diesel-dsp-processor', DieselWorkletProcessor);
