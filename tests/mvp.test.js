import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  stripCComments,
  parseSoundHeader,
  createSyntheticIdleWave,
  createSyntheticRevWave
} from '../src/h_parser.js';
import {
  CURVE_LINEAR_HEAVY_TRUCK,
  DEFAULT_ENGINE_CONFIG,
  reMap,
  computePlaybackRate,
  computeIdleRevMixWeights,
  EnginePhysics
} from '../src/physics.js';
import { DieselDspEngine } from '../src/dsp_engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const SOUNDS_DIR = path.join(
  PROJECT_ROOT,
  'referencia',
  'Rc_Engine_Sound_ESP32',
  'src',
  'vehicles',
  'sounds'
);

test('h_parser: remove comentários, aceita vírgula final, prefixos e typo jakeBrakwSampleRate', () => {
  const sampleHeader = `
    /* bloco de comentário
       com números 99999 */
    const unsigned int jakeBrakwSampleRate = 22050; // comentário de linha
    const unsigned int revSampleCount = 4;
    const signed char revSamples[] = {
      0, -64, 64, 127,
    };
  `;

  assert.equal(stripCComments('// foo\nbar').trim(), 'bar');

  const parsed = parseSoundHeader(sampleHeader, 'teste_jake.h');
  assert.equal(parsed.sampleRate, 22050);
  assert.equal(parsed.sampleCount, 4);
  assert.equal(parsed.declaredSampleCount, 4);
  assert.equal(parsed.symbolName, 'revSamples');
  assert.equal(parsed.isSynthetic, false);
  assert.deepEqual(Array.from(parsed.samples), [0, -64, 64, 127]);
  assert.equal(parsed.warnings.length, 0);
});

test('h_parser: valida erros em entradas inválidas e aplica warnings quando count difere', () => {
  assert.throws(() => parseSoundHeader('const int x = 1;', 'sem_rate.h'), /sampleRate/);
  assert.throws(
    () =>
      parseSoundHeader(
        'const unsigned int sampleRate = 22050; const signed char samples[] = { 1, abc };',
        'lixo.h'
      ),
    /Token inválido/
  );
  assert.throws(
    () =>
      parseSoundHeader(
        'const unsigned int sampleRate = 22050; const signed char samples[] = { };',
        'vazio.h'
      ),
    /não contém amostras/
  );

  const mismatched = parseSoundHeader(
    'const unsigned int sampleRate = 22050; const unsigned int sampleCount = 10; const signed char samples[] = { 1, 200, -200 };',
    'mismatch.h'
  );
  assert.equal(mismatched.sampleCount, 3);
  assert.deepEqual(Array.from(mismatched.samples), [1, 127, -128]);
  assert.equal(mismatched.warnings.length, 2);
});

test('h_parser: gera fallbacks sintéticos válidos em Int8Array com DC próximo de zero', () => {
  for (const wave of [createSyntheticIdleWave(), createSyntheticRevWave()]) {
    assert.ok(wave.samples instanceof Int8Array);
    assert.equal(wave.isSynthetic, true);
    assert.equal(wave.sampleRate, 22050);
    assert.equal(wave.sampleCount, 4410);

    let sum = 0;
    for (let i = 0; i < wave.samples.length; i++) {
      const s = wave.samples[i];
      assert.ok(s >= -128 && s <= 127);
      sum += s;
    }
    const dcMean = Math.abs(sum / wave.samples.length);
    assert.ok(dcMean < 1.0, `DC médio alto: ${dcMean}`);
  }
});

test('h_parser: lê corretamente arquivos .h reais do Rc_Engine_Sound_ESP32', async () => {
  const expectations = [
    { file: 'ScaniaV8idle.h', rate: 22050, count: 4406 },
    { file: '1000HpScaniaV8rev.h', rate: 22050, count: 4616 },
    { file: '3408CatIdle.h', rate: 22050, count: 4963 },
    { file: '1981KenworthW900A_DetroitIdle.h', rate: 22050, count: 2753 }
  ];

  for (const item of expectations) {
    const content = await fs.readFile(path.join(SOUNDS_DIR, item.file), 'utf8');
    const parsed = parseSoundHeader(content, item.file);
    assert.equal(parsed.sampleRate, item.rate, item.file);
    assert.equal(parsed.sampleCount, item.count, item.file);
    assert.equal(parsed.declaredSampleCount, item.count, item.file);
    assert.ok(parsed.samples instanceof Int8Array);
  }
});

test('physics: reMap reproduz exatamente os pontos de CURVE_LINEAR_HEAVY_TRUCK', () => {
  assert.equal(reMap(CURVE_LINEAR_HEAVY_TRUCK, -10), 0);
  assert.equal(reMap(CURVE_LINEAR_HEAVY_TRUCK, 0), 0);
  assert.equal(reMap(CURVE_LINEAR_HEAVY_TRUCK, 41.5), 60);
  assert.equal(reMap(CURVE_LINEAR_HEAVY_TRUCK, 83), 120);
  assert.equal(reMap(CURVE_LINEAR_HEAVY_TRUCK, 250), 272);
  assert.equal(reMap(CURVE_LINEAR_HEAVY_TRUCK, 500), 500);
  assert.equal(reMap(CURVE_LINEAR_HEAVY_TRUCK, 900), 500);
  assert.equal(reMap(CURVE_LINEAR_HEAVY_TRUCK, 1500), 500);
});

test('physics: inércia acc=2 (0->500 em 0.5s) e dec=1 (500->0 em 1.0s) consistentes a 60 Hz e 500 Hz', () => {
  for (const hz of [60, 500]) {
    const dt = 1 / hz;
    const phys = new EnginePhysics({ ...DEFAULT_ENGINE_CONFIG, acc: 2, dec: 1 });
    phys.setThrottlePercent(100);

    const stepsUp = Math.round(0.5 * hz);
    let state;
    for (let i = 0; i < stepsUp; i++) {
      state = phys.step(dt);
    }
    assert.ok(Math.abs(state.currentRpm - 500) < 1e-6, `Subida em ${hz} Hz: ${state.currentRpm}`);

    phys.setThrottlePercent(0);
    const stepsDown = Math.round(1.0 * hz);
    for (let i = 0; i < stepsDown; i++) {
      state = phys.step(dt);
    }
    assert.ok(Math.abs(state.currentRpm - 0) < 1e-6, `Descida em ${hz} Hz: ${state.currentRpm}`);
  }
});

test('physics: computePlaybackRate, crossfade Idle/Rev e desligamento do motor', () => {
  assert.equal(computePlaybackRate(0, 290), 1);
  assert.ok(Math.abs(computePlaybackRate(500, 290) - 2.9) < 1e-9);

  for (const rpm of [0, 50, 150, 275, 400, 500]) {
    const mix = computeIdleRevMixWeights(rpm, 50, 500, 100);
    assert.ok(Math.abs(mix.idleMixWeight + mix.revMixWeight - 1) < 1e-9);
  }

  assert.deepEqual(computeIdleRevMixWeights(30, 50, 500, 100), {
    idleMixWeight: 1,
    revMixWeight: 0
  });
  assert.deepEqual(computeIdleRevMixWeights(500, 50, 500, 100), {
    idleMixWeight: 0,
    revMixWeight: 1
  });
  const mid = computeIdleRevMixWeights(275, 50, 500, 100);
  assert.ok(Math.abs(mid.idleMixWeight - 0.5) < 1e-9);
  assert.ok(Math.abs(mid.revMixWeight - 0.5) < 1e-9);

  const phys = new EnginePhysics();
  phys.setThrottlePercent(100);
  for (let i = 0; i < 60; i++) phys.step(1 / 60);
  assert.equal(phys.currentRpm, 500);

  phys.setEngineRunning(false);
  let state;
  for (let i = 0; i < 120; i++) {
    state = phys.step(1 / 60);
  }
  assert.equal(state.currentRpm, 0);
  assert.equal(state.idleGain, 0);
  assert.equal(state.revGain, 0);
});

test('dsp_engine: interpolação linear exata e wrap circular sem salto', () => {
  const dsp = new DieselDspEngine(22050);
  dsp.setIdleBuffer(new Int8Array([40, 100, 0, -40]), 22050);
  dsp.applyPhysicsState(
    {
      engineRunning: true,
      playbackRate: 0.5,
      idleGain: 1.0,
      revGain: 0,
      masterGain: 1.0
    },
    true
  );

  const block = new Float32Array(9);
  dsp.renderBlock(block);

  // sample[0]=40, midpoint(40,100)=70, sample[1]=100, ..., midpoint(-40,40)=0, wrap -> 40
  const scale = 0.8 / 128.0;
  assert.ok(Math.abs(block[0] - 40 * scale) < 1e-6);
  assert.ok(Math.abs(block[1] - 70 * scale) < 1e-6);
  assert.ok(Math.abs(block[2] - 100 * scale) < 1e-6);
  assert.ok(Math.abs(block[6] - -40 * scale) < 1e-6);
  assert.ok(Math.abs(block[7] - 0) < 1e-6);
  assert.ok(Math.abs(block[8] - 40 * scale) < 1e-6);
});

test('dsp_engine: DDS escala frequência proporcionalmente ao playbackRate em taxa fixa', () => {
  const N = 256;
  const wave = new Int8Array(N);
  for (let i = 0; i < N; i++) {
    wave[i] = Math.round(100 * Math.cos((2 * Math.PI * i) / N));
  }

  function countRisingZeroCrossings(rate) {
    const dsp = new DieselDspEngine(44100);
    dsp.setIdleBuffer(wave, 44100);
    dsp.applyPhysicsState(
      { engineRunning: true, playbackRate: rate, idleGain: 1, revGain: 0, masterGain: 1 },
      true
    );
    const out = new Float32Array(2048);
    dsp.renderBlock(out);
    let crossings = 0;
    for (let i = 1; i < out.length; i++) {
      if (out[i - 1] < 0 && out[i] >= 0) crossings++;
    }
    return crossings;
  }

  const c1 = countRisingZeroCrossings(1.0);
  const c25 = countRisingZeroCrossings(2.5);
  assert.equal(c1, 8);
  assert.equal(c25, 20);
});

test('dsp_engine: mixagem Idle+Rev, detecção de clipping e silêncio com motor parado', () => {
  const dsp = new DieselDspEngine(22050);
  dsp.setIdleBuffer(new Int8Array([100, 100]), 22050);
  dsp.setRevBuffer(new Int8Array([100, 100]), 22050);

  // Mixagem sem clipping: (100*0.5 + 100*0.5) * 0.8 * 1.0 / 128 = 0.625
  dsp.applyPhysicsState(
    { engineRunning: true, playbackRate: 1, idleGain: 0.5, revGain: 0.5, masterGain: 1 },
    true
  );
  const mixOut = new Float32Array(4);
  const mixStats = dsp.renderBlock(mixOut);
  assert.equal(mixStats.clipped, false);
  assert.ok(Math.abs(mixOut[0] - 0.625) < 1e-6);

  // Clipping forçado (> 1.0): gain total alto -> constrain em 1.0 e clipCount > 0
  dsp.applyPhysicsState(
    { engineRunning: true, playbackRate: 1, idleGain: 2.5, revGain: 0, masterGain: 1.5 },
    true
  );
  const clipOut = new Float32Array(4);
  const clipStats = dsp.renderBlock(clipOut);
  assert.equal(clipStats.clipped, true);
  assert.equal(clipStats.clipCount, 4);
  assert.ok(clipStats.peakAbs > 1.0);
  for (let i = 0; i < clipOut.length; i++) {
    assert.equal(clipOut[i], 1.0);
  }

  // Motor parado imediato -> silêncio total
  dsp.applyPhysicsState(
    { engineRunning: false, playbackRate: 1, idleGain: 1, revGain: 1, masterGain: 1 },
    true
  );
  const offOut = new Float32Array(8);
  const offStats = dsp.renderBlock(offOut);
  assert.equal(offStats.peakAbs, 0);
  for (let i = 0; i < offOut.length; i++) {
    assert.equal(offOut[i], 0);
  }
});

test('dsp_engine + h_parser: estresse de 100 blocos de 128 amostras com buffers reais do Scania V8', async () => {
  const [idleText, revText] = await Promise.all([
    fs.readFile(path.join(SOUNDS_DIR, 'ScaniaV8idle.h'), 'utf8'),
    fs.readFile(path.join(SOUNDS_DIR, '1000HpScaniaV8rev.h'), 'utf8')
  ]);
  const idleWave = parseSoundHeader(idleText, 'ScaniaV8idle.h');
  const revWave = parseSoundHeader(revText, '1000HpScaniaV8rev.h');

  const physics = new EnginePhysics(DEFAULT_ENGINE_CONFIG);
  const dsp = new DieselDspEngine(48000);
  dsp.setIdleBuffer(idleWave.samples, idleWave.sampleRate);
  dsp.setRevBuffer(revWave.samples, revWave.sampleRate);
  dsp.applyPhysicsState(physics.getState(), true);

  const block = new Float32Array(128);
  let nonZeroSamples = 0;

  for (let b = 0; b < 100; b++) {
    physics.setThrottlePercent(b < 50 ? 100 : 20);
    const state = physics.step(128 / 48000);
    dsp.applyPhysicsState(state, false);
    dsp.renderBlock(block);

    for (let i = 0; i < block.length; i++) {
      const sample = block[i];
      assert.ok(Number.isFinite(sample), `Amostra inválida no bloco ${b}: ${sample}`);
      assert.ok(sample >= -1.0 && sample <= 1.0, `Amostra fora de [-1, 1]: ${sample}`);
      if (sample !== 0) {
        nonZeroSamples++;
      }
    }
  }

  assert.ok(nonZeroSamples > 1000, 'Esperado áudio ativo no teste de estresse');
});
