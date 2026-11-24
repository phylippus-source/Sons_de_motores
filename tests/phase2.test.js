import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSoundHeader, createSyntheticSoundPack } from '../src/h_parser.js';
import {
  ENGINE_STATE,
  DEFAULT_ENGINE_CONFIG,
  EnginePhysics
} from '../src/physics.js';
import {
  DieselDspEngine,
  hardClipSample,
  softClipSample,
  computeKnockCylinderGain
} from '../src/dsp_engine.js';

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

test('h_parser (Fase 2): extrai HORN_LOOP e lê todos os .h de eventos reais do Scania V8 e CAT', async () => {
  const scaniaHornText = await fs.readFile(path.join(SOUNDS_DIR, 'ScaniaV8trainHorn.h'), 'utf8');
  const scaniaHorn = parseSoundHeader(scaniaHornText, 'ScaniaV8trainHorn.h');
  assert.equal(scaniaHorn.loopEnabled, true);
  assert.equal(scaniaHorn.loopBegin, 4852);
  assert.equal(scaniaHorn.loopEnd, 5516);
  assert.equal(scaniaHorn.sampleRate, 22050);

  const catHornText = await fs.readFile(path.join(SOUNDS_DIR, 'CaboverCAThorn.h'), 'utf8');
  const catHorn = parseSoundHeader(catHornText, 'CaboverCAThorn.h');
  assert.equal(catHorn.loopEnabled, true);
  assert.equal(catHorn.loopBegin, 1752);
  assert.equal(catHorn.loopEnd, 1870);

  const realEventFiles = [
    { file: 'ScaniaV8start.h', count: 26985 },
    { file: 'ScaniaV8knockExtreme.h', count: 156 },
    { file: '1000HpScaniaV8wastegate.h', count: 18361 },
    { file: 'TruckAirBrakes2.h', count: 11537 },
    { file: 'ParkingBrake.h', count: 68549 }
  ];

  for (const item of realEventFiles) {
    const text = await fs.readFile(path.join(SOUNDS_DIR, item.file), 'utf8');
    const parsed = parseSoundHeader(text, item.file);
    assert.equal(parsed.sampleRate, 22050, item.file);
    assert.equal(parsed.sampleCount, item.count, item.file);
    assert.ok(parsed.samples instanceof Int8Array);
  }

  const badLoop = parseSoundHeader(
    `#define HORN_LOOP
     const unsigned int hornSampleRate = 22050;
     const unsigned int hornSampleCount = 4;
     const unsigned int hornLoopBegin = 2;
     const unsigned int hornLoopEnd = 10;
     const signed char hornSamples[] = { 0, 10, -10, 0 };`,
    'bad_loop.h'
  );
  assert.equal(badLoop.loopEnabled, false);
  assert.ok(badLoop.warnings.some((w) => w.includes('loop')));
});

test('h_parser (Fase 2): createSyntheticSoundPack gera os 8 canais com DC baixo e horn com loop', () => {
  const pack = createSyntheticSoundPack(22050);
  const expectedKeys = [
    'idle',
    'rev',
    'start',
    'knock',
    'wastegate',
    'airBrake',
    'parkingBrake',
    'horn'
  ];

  for (const key of expectedKeys) {
    const wave = pack[key];
    assert.ok(wave, `Canal ausente: ${key}`);
    assert.ok(wave.samples instanceof Int8Array);
    assert.equal(wave.sampleRate, 22050);
    assert.equal(wave.isSynthetic, true);

    let sum = 0;
    for (let i = 0; i < wave.samples.length; i++) {
      sum += wave.samples[i];
    }
    const dcMean = Math.abs(sum / wave.samples.length);
    assert.ok(dcMean < 1.2, `DC alto em ${key}: ${dcMean}`);
  }

  assert.equal(pack.horn.loopEnabled, true);
  assert.ok(pack.horn.loopEnd > pack.horn.loopBegin);
  assert.ok(pack.horn.loopEnd < pack.horn.sampleCount);
});

test('physics (Fase 2): ciclo completo OFF -> STARTING -> RUNNING -> STOPPING -> PARKING_BRAKE -> OFF', () => {
  const phys = new EnginePhysics(DEFAULT_ENGINE_CONFIG, { initialState: ENGINE_STATE.OFF });
  phys.setEventDurations({ startSeconds: 0.5, parkingBrakeSeconds: 0.4 });

  assert.equal(phys.engineState, ENGINE_STATE.OFF);
  assert.equal(phys.engineRunning, false);

  phys.requestStart();
  assert.equal(phys.engineState, ENGINE_STATE.STARTING);
  assert.equal(phys.startSeq, 1);

  let state = phys.getState();
  for (let i = 0; i < 20; i++) {
    state = phys.step(0.02); // 0.40s < 0.50s
  }
  assert.equal(state.engineState, ENGINE_STATE.STARTING);
  assert.equal(state.airBrakeSeq, 0);

  for (let i = 0; i < 6; i++) {
    state = phys.step(0.02); // passa de 0.50s
  }
  assert.equal(state.engineState, ENGINE_STATE.RUNNING);
  assert.equal(state.engineRunning, true);
  assert.equal(state.airBrakeSeq, 1);

  // Desligar a partir de giro alto (500 RPM, ~2.9x): STOPPING desacelera continuamente mantendo volume audível
  phys.setThrottlePercent(100);
  for (let i = 0; i < 35; i++) {
    state = phys.step(0.02); // sobe RPM até 500
  }
  assert.ok(state.playbackRate > 2.0);

  phys.requestStop();
  assert.equal(phys.engineState, ENGINE_STATE.STOPPING);

  const firstStop = phys.step(0.05);
  const initialStopGain = firstStop.idleGain;
  let gainAt600ms = 0;
  let minStopPlaybackRate = firstStop.playbackRate;

  let reachedParking = false;
  for (let i = 1; i < 60; i++) {
    state = phys.step(0.05);
    const elapsed = (i + 1) * 0.05;
    if (state.engineState === ENGINE_STATE.STOPPING) {
      assert.ok(state.playbackRate <= firstStop.playbackRate);
      assert.ok(state.idleGain <= initialStopGain);
      if (state.playbackRate < minStopPlaybackRate) {
        minStopPlaybackRate = state.playbackRate;
      }
      if (Math.abs(elapsed - 0.6) < 0.03) {
        gainAt600ms = state.idleGain;
      }
    }
    if (state.engineState === ENGINE_STATE.PARKING_BRAKE) {
      reachedParking = true;
      assert.equal(state.parkingBrakeSeq, 1);
      break;
    }
  }
  assert.equal(reachedParking, true);
  assert.ok(gainAt600ms > 0.15, `idleGain aos 0.6s muito baixo: ${gainAt600ms}`);
  assert.ok(minStopPlaybackRate < 0.3, `playbackRate final em stopping alto: ${minStopPlaybackRate}`);

  for (let i = 0; i < 15; i++) {
    state = phys.step(0.05); // > 0.40s
  }
  assert.equal(state.engineState, ENGINE_STATE.OFF);
});

test('physics (Fase 2): wastegate manual/teclado S com latch de ganho e ganho do Diesel Knock por acelerador', () => {
  const phys = new EnginePhysics({
    ...DEFAULT_ENGINE_CONFIG,
    dieselKnockStartPoint: 10,
    dieselKnockIdleVolumePercentage: 0,
    dieselKnockVolumePercentage: 400,
    wastegateVolumePercentage: 250,
    wastegateIdleVolumePercentage: 1,
    wastegateDropThreshold: 70,
    wastegateCooldownSeconds: 1.0
  });

  // Em marcha lenta (RPM = 0), triggerWastegate() manual mantém wastegateGain >= 2.0
  let state = phys.step(1 / 60);
  assert.equal(state.knockGain, 0);
  phys.triggerWastegate();
  state = phys.getState();
  assert.equal(state.wastegateSeq, 1);
  assert.ok(state.wastegateGain >= 2.0, `wastegateGain manual em idle: ${state.wastegateGain}`);

  // Acelera para 100% por 0.5 s (RPM > 120 e currentThrottleFaded = 500)
  phys.setThrottlePercent(100);
  for (let i = 0; i < 35; i++) {
    state = phys.step(1 / 60);
  }
  assert.ok(state.currentRpm > 300);
  assert.ok(Math.abs(state.knockGain - 4.0) < 1e-6);

  // Soltar simulando tecla S (-70%/s) deve disparar wastegate em < 0.4 s e manter latch após RPM cair
  let seqBeforeRelease = state.wastegateSeq;
  for (let i = 0; i < 24; i++) {
    phys.setThrottlePercent(Math.max(0, phys.throttlePercent - 70 / 60));
    state = phys.step(1 / 60);
  }
  assert.equal(state.wastegateSeq, seqBeforeRelease + 1);
  const latchedGain = state.wastegateGain;
  assert.ok(latchedGain >= 1.5, `wastegateGain após disparo em S: ${latchedGain}`);

  // Mesmo após soltar totalmente até RPM cair para 0, wastegateGain permanece com latch audível até próximo disparo
  phys.setThrottlePercent(0);
  for (let i = 0; i < 65; i++) state = phys.step(1 / 60);
  assert.equal(state.currentRpm, 0);
  assert.ok(state.wastegateGain >= 1.5);

  // Cooldown já venceu: novo pico + queda instantânea dispara novamente
  phys.setThrottlePercent(100);
  for (let i = 0; i < 15; i++) state = phys.step(1 / 60);
  const seqAfterRecharge = state.wastegateSeq;
  phys.setThrottlePercent(0);
  state = phys.step(1 / 60);
  assert.equal(state.wastegateSeq, seqAfterRecharge + 1);
});

test('dsp_engine (Fase 2): sincronismo Idle->Knock, acentuação V8 e taxa fixa invariante ao pitch', () => {
  assert.equal(computeKnockCylinderGain(4, 'V8', 0.3), 1.0);
  assert.equal(computeKnockCylinderGain(8, 'V8', 0.3), 1.0);
  assert.equal(computeKnockCylinderGain(2, 'V8', 0.3), 0.3);

  function captureKnockPulses(playbackRate) {
    const dsp = new DieselDspEngine(22050);
    // Idle zerado para isolar exatamente o sinal de knock na saída
    dsp.setIdleBuffer(new Int8Array(800), 22050);
    // Knock de 20 amostras com degrau constante 100 em taxa fixa 22050 Hz
    dsp.setChannelBuffer('knock', new Int8Array(20).fill(100), 22050);

    dsp.applyPhysicsState(
      {
        engineState: 'RUNNING',
        playbackRate,
        idleGain: 0,
        revGain: 0,
        knockGain: 1.0,
        knockInterval: 8,
        knockCylinderMode: 'V8',
        knockAdaptiveFactor: 0.25,
        masterGain: 1.0,
        clipMode: 'hard',
        clipDrive: 1.0
      },
      true
    );

    const out = new Float32Array(1200);
    const stats = dsp.renderBlock(out);
    return { out, stats };
  }

  // A 1.0x em 22050 Hz, idleCount=800 e knockInterval=8 -> 1 knock a cada 100 amostras (12 em 1200 amostras)!
  // Cilindros 2, 3, 5, 6, 7 têm amplitude 0.25x e cilindro 4 (em amostra 299) tem 1.0x!
  const lowPitch = captureKnockPulses(1.0);
  assert.equal(lowPitch.stats.knockTriggersInBlock, 12);

  const secondaryPeak = Math.max(...lowPitch.out.slice(100, 125)); // cilindro 2 (~100)
  const accentedPeak = Math.max(...lowPitch.out.slice(295, 325)); // cilindro 4 (~300)
  assert.ok(accentedPeak > secondaryPeak * 3.5, `accented=${accentedPeak}, sec=${secondaryPeak}`);

  // Em 2.9x de pitch do motor, a DURAÇÃO de cada pulso do knock em taxa fixa continua ~20 amostras!
  const highPitch = captureKnockPulses(2.9);
  assert.ok(highPitch.stats.knockTriggersInBlock > lowPitch.stats.knockTriggersInBlock);

  let firstPulseStart = -1;
  let firstPulseLen = 0;
  for (let i = 0; i < highPitch.out.length; i++) {
    if (highPitch.out[i] > 0.001) {
      if (firstPulseStart === -1) firstPulseStart = i;
      firstPulseLen++;
    } else if (firstPulseStart !== -1) {
      break;
    }
  }
  // knock de 20 amostras com stepOneShotChannel encerra ao atingir >= 19 -> 19 amostras em taxa fixa
  assert.ok(
    firstPulseLen >= 18 && firstPulseLen <= 20,
    `Duração do knock mudou com playbackRate: ${firstPulseLen}`
  );
});

test('dsp_engine (Fase 2): loop contínuo da buzina enquanto pressionada e release natural ao soltar', () => {
  const hornSamples = new Int8Array(40);
  for (let i = 0; i < 40; i++) {
    hornSamples[i] = i < 10 ? 20 : i < 20 ? 80 : 30;
  }

  const dsp = new DieselDspEngine(22050);
  dsp.setChannelBuffer('horn', hornSamples, 22050, {
    loopEnabled: true,
    loopBegin: 10,
    loopEnd: 20
  });

  // Segura buzina por 100 amostras (mais que 2.5x o arquivo inteiro)
  dsp.applyPhysicsState(
    {
      engineState: 'OFF',
      hornActive: true,
      hornGain: 1.0,
      masterGain: 1.0
    },
    true
  );

  const sustainedBlock = new Float32Array(100);
  const sStats = dsp.renderBlock(sustainedBlock);
  assert.equal(sStats.activeSounds.horn, true);
  // Na amostra 85 deve estar sustentando dentro do loop (valor ~ 80 * 0.8 / 128 = 0.5)
  assert.ok(Math.abs(sustainedBlock[85] - 0.5) < 1e-5, `Valor sustentado: ${sustainedBlock[85]}`);

  // Solta a buzina: deve terminar a cauda (20..39) e silenciar completamente
  dsp.applyPhysicsState(
    {
      engineState: 'OFF',
      hornActive: false,
      hornGain: 1.0,
      masterGain: 1.0
    },
    true
  );

  const releaseBlock = new Float32Array(60);
  dsp.renderBlock(releaseBlock);
  // Final do bloco após os ~30 samples restantes precisa ser zero absoluto
  assert.equal(releaseBlock[59], 0);
});

test('dsp_engine (Fase 2): comparação matemática hardClipSample vs softClipSample no bloco', () => {
  assert.equal(softClipSample(0), 0);
  assert.equal(softClipSample(3.0), 1.0);
  assert.equal(softClipSample(-3.0), -1.0);
  assert.equal(hardClipSample(1.5), 1.0);
  assert.ok(softClipSample(1.5) < 1.0 && softClipSample(1.5) > 0.85);

  const testWave = new Int8Array([100, 120, -100, -120]);
  function renderMode(clipMode) {
    const dsp = new DieselDspEngine(22050);
    dsp.setIdleBuffer(testWave, 22050);
    dsp.applyPhysicsState(
      {
        engineState: 'RUNNING',
        playbackRate: 1.0,
        idleGain: 1.5,
        revGain: 0,
        masterGain: 1.0,
        clipMode,
        clipDrive: 2.0
      },
      true
    );
    const out = new Float32Array(16);
    const stats = dsp.renderBlock(out);
    return { out, stats };
  }

  const hardRes = renderMode('hard');
  const softRes = renderMode('soft');

  assert.equal(hardRes.stats.clipped, true);
  assert.ok(hardRes.stats.peakAbs > 1.5);
  assert.equal(hardRes.stats.postClipPeakAbs, 1.0);

  assert.equal(softRes.stats.clipped, true);
  assert.ok(softRes.stats.peakAbs > 1.5);
  assert.ok(softRes.stats.postClipPeakAbs < 1.0, `soft postPeak=${softRes.stats.postClipPeakAbs}`);
});

test('dsp_engine (Fase 2.1): AirBrake e ParkingBrake produzem saída audível (peakAbs >= 0.45)', async () => {
  const airText = await fs.readFile(path.join(SOUNDS_DIR, 'TruckAirBrakes2.h'), 'utf8');
  const parkText = await fs.readFile(path.join(SOUNDS_DIR, 'ParkingBrake.h'), 'utf8');
  const airWave = parseSoundHeader(airText, 'TruckAirBrakes2.h');
  const parkWave = parseSoundHeader(parkText, 'ParkingBrake.h');

  const dspAir = new DieselDspEngine(48000);
  dspAir.setChannelBuffer('airBrake', airWave.samples, airWave.sampleRate);
  dspAir.applyPhysicsState(
    {
      engineState: 'OFF',
      airBrakeGain: 1.5,
      masterGain: 0.8,
      airBrakeSeq: 1
    },
    true
  );
  const airStats = dspAir.renderBlock(new Float32Array(24000));
  assert.ok(airStats.peakAbs >= 0.45, `AirBrake peakAbs baixo: ${airStats.peakAbs}`);

  const dspPark = new DieselDspEngine(48000);
  dspPark.setChannelBuffer('parkingBrake', parkWave.samples, parkWave.sampleRate);
  dspPark.applyPhysicsState(
    {
      engineState: 'OFF',
      parkingBrakeGain: 1.5,
      masterGain: 0.8,
      parkingBrakeSeq: 1
    },
    true
  );
  const parkStats = dspPark.renderBlock(new Float32Array(48000));
  assert.ok(parkStats.peakAbs >= 0.45, `ParkingBrake peakAbs baixo: ${parkStats.peakAbs}`);
});

test('dsp_engine + h_parser (Fase 2): estresse 8 canais reais do Scania V8 em modos hard e soft', async () => {
  const fileMap = {
    idle: 'ScaniaV8idle.h',
    rev: '1000HpScaniaV8rev.h',
    start: 'ScaniaV8start.h',
    knock: 'ScaniaV8knockExtreme.h',
    wastegate: '1000HpScaniaV8wastegate.h',
    airBrake: 'TruckAirBrakes2.h',
    parkingBrake: 'ParkingBrake.h',
    horn: 'ScaniaV8trainHorn.h'
  };

  const parsedBuffers = {};
  for (const [ch, fname] of Object.entries(fileMap)) {
    const text = await fs.readFile(path.join(SOUNDS_DIR, fname), 'utf8');
    parsedBuffers[ch] = parseSoundHeader(text, fname);
  }

  for (const clipMode of ['hard', 'soft']) {
    const phys = new EnginePhysics(
      { ...DEFAULT_ENGINE_CONFIG, clipMode, clipDrive: 1.6 },
      { initialState: ENGINE_STATE.OFF }
    );
    phys.setEventDurations({
      startSeconds: 0.08,
      parkingBrakeSeconds: 0.08
    });

    const dsp = new DieselDspEngine(48000);
    for (const [ch, wave] of Object.entries(parsedBuffers)) {
      dsp.setChannelBuffer(ch, wave.samples, wave.sampleRate, {
        loopEnabled: wave.loopEnabled,
        loopBegin: wave.loopBegin,
        loopEnd: wave.loopEnd
      });
    }

    const seenActive = new Set();
    const block = new Float32Array(128);

    phys.requestStart();

    // 1000 blocos @ 48 kHz / 128 = ~2.67s, cobrindo partida, aceleração (>120 RPM), wastegate, buzina e parada completa (2.0s)
    for (let b = 0; b < 1000; b++) {
      if (b === 40) phys.setThrottlePercent(100);
      if (b === 140) phys.setThrottlePercent(0); // RPM > 250 -> dispara wastegate automático
      if (b === 150) phys.setHornActive(true);
      if (b === 180) phys.setHornActive(false);
      if (b === 200) phys.requestStop();

      const state = phys.step(128 / 48000);
      dsp.applyPhysicsState(state, false);
      const stats = dsp.renderBlock(block);

      for (const [k, active] of Object.entries(stats.activeSounds)) {
        if (active) seenActive.add(k);
      }

      for (let i = 0; i < block.length; i++) {
        assert.ok(Number.isFinite(block[i]), `NaN/Inf em ${clipMode} bloco ${b}`);
        assert.ok(block[i] >= -1.0 && block[i] <= 1.0, `Fora de [-1,1] em ${clipMode}: ${block[i]}`);
      }
    }

    for (const expectedCh of [
      'start',
      'idle',
      'rev',
      'knock',
      'wastegate',
      'airBrake',
      'parkingBrake',
      'horn'
    ]) {
      assert.ok(seenActive.has(expectedCh), `Canal ${expectedCh} não ativou em ${clipMode}`);
    }
  }
});
