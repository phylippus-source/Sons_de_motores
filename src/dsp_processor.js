import { DieselDspEngine } from './dsp_engine.js';

/**
 * Adaptador AudioWorkletProcessor do simulador Clean-Room.
 * Processa blocos fixos (espelho de DMA I2S) na thread de áudio dedicada.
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
    this.accumulatedClipped = false;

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
      if (message.channel === 'idle') {
        this.engine.setIdleBuffer(samples, message.sampleRate);
      } else if (message.channel === 'rev') {
        this.engine.setRevBuffer(samples, message.sampleRate);
      }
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
      clipped: this.accumulatedClipped,
      sampleRate,
      blockSize
    });

    this.blocksSinceScopeSend = 0;
    this.accumulatedPeak = 0;
    this.accumulatedClipped = false;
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
    if (stats.clipped) {
      this.accumulatedClipped = true;
    }

    this.blocksSinceScopeSend++;
    if (this.blocksSinceScopeSend >= this.scopeSendIntervalBlocks) {
      this.publishTelemetry(ch0.length);
    }

    return true;
  }
}

registerProcessor('diesel-dsp-processor', DieselWorkletProcessor);
