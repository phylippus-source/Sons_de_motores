import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function createClassList() {
  const classes = new Set();
  return {
    add(...names) {
      for (const n of names) classes.add(n);
    },
    remove(...names) {
      for (const n of names) classes.delete(n);
    },
    toggle(name, force) {
      if (force === undefined) {
        if (classes.has(name)) {
          classes.delete(name);
          return false;
        }
        classes.add(name);
        return true;
      }
      if (force) {
        classes.add(name);
        return true;
      }
      classes.delete(name);
      return false;
    },
    contains(name) {
      return classes.has(name);
    },
    toArray() {
      return Array.from(classes);
    }
  };
}

class MockHtmlBaseElement {
  constructor(tagName, id = '', attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.type = attrs.type || '';
    this.value = attrs.value ?? '';
    this.min = attrs.min ?? '';
    this.max = attrs.max ?? '';
    this.step = attrs.step ?? '';
    this.textContent = '';
    this.innerHTML = '';
    this.title = '';
    this.style = {};
    this.dataset = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('data-')) {
        const camel = k
          .slice(5)
          .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = v;
      }
    }
    this.classList = createClassList();
    if (attrs.class) {
      for (const cls of attrs.class.split(/\s+/).filter(Boolean)) {
        this.classList.add(cls);
      }
    }
    this.listeners = new Map();
    this.blurCount = 0;
    this.clientWidth = 900;
    this.clientHeight = 260;
    this.width = 900;
    this.height = 260;
    this._ctx2d = null;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, []);
    }
    this.listeners.get(type).push(handler);
  }

  dispatchEvent(event) {
    const handlers = this.listeners.get(event.type) || [];
    const evt = {
      ...event,
      target: event.target ?? this,
      currentTarget: this,
      preventDefault: event.preventDefault ?? (() => {})
    };
    for (const fn of handlers) {
      fn(evt);
    }
  }

  click() {
    this.dispatchEvent({ type: 'click' });
  }

  blur() {
    this.blurCount++;
  }

  getContext(kind) {
    if (kind !== '2d') return null;
    if (!this._ctx2d) {
      this._ctx2d = {
        drawCalls: 0,
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 1,
        font: '',
        save() {},
        restore() {},
        scale() {},
        fillRect() {
          this.drawCalls++;
        },
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {
          this.drawCalls++;
        },
        arc() {},
        fill() {},
        fillText() {},
        measureText(text) {
          return { width: String(text || '').length * 6 };
        },
        setLineDash() {}
      };
    }
    return this._ctx2d;
  }
}

class MockInputElement extends MockHtmlBaseElement {}
class MockSelectElement extends MockHtmlBaseElement {}

function parseAttributes(attrText) {
  const attrs = {};
  const attrRegex = /([a-zA-Z_:][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = attrRegex.exec(attrText)) !== null) {
    attrs[match[1]] = match[2] ?? match[3] ?? '';
  }
  return attrs;
}

function createDomFromHtml(html) {
  const byId = new Map();
  const allElements = [];

  const tagRegex = /<(button|input|select|canvas|div|span|strong|dd|p|label)\b([^>]*)>/gi;
  let m;
  while ((m = tagRegex.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = parseAttributes(m[2]);
    let el;
    if (tag === 'input') {
      el = new MockInputElement(tag, attrs.id || '', attrs);
    } else if (tag === 'select') {
      el = new MockSelectElement(tag, attrs.id || '', attrs);
    } else {
      el = new MockHtmlBaseElement(tag, attrs.id || '', attrs);
    }
    allElements.push(el);
    if (el.id) {
      byId.set(el.id, el);
    }
  }

  const windowListeners = new Map();
  const mockWindow = {
    location: { protocol: 'http:' },
    devicePixelRatio: 1,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) {
        windowListeners.set(type, []);
      }
      windowListeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const list = windowListeners.get(event.type) || [];
      const evt = {
        ...event,
        preventDefault: event.preventDefault ?? (() => {})
      };
      for (const fn of list) {
        fn(evt);
      }
    }
  };

  const mockDocument = {
    getElementById(id) {
      return byId.get(id) ?? null;
    },
    querySelectorAll(selector) {
      const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (attrMatch) {
        const camel = attrMatch[1]
          .replace(/^data-/, '')
          .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        return allElements.filter((el) => camel in el.dataset);
      }
      return [];
    }
  };

  return { byId, allElements, mockWindow, mockDocument };
}

test('E2E Browser Harness: todos os botões, atalhos, presets, sliders e fluxo PCM estéreo até a saída', async (t) => {
  const indexHtml = await fs.readFile(path.join(PROJECT_ROOT, 'index.html'), 'utf8');
  const { byId, mockWindow, mockDocument } = createDomFromHtml(indexHtml);

  let fakeNowMs = 0;
  let rafQueue = [];
  let registeredProcessorCtor = null;
  let activeProcessor = null;
  let activeAudioCtx = null;
  let createdForbiddenNodes = [];
  let workletModulesLoaded = [];
  let connectedDestinationValid = false;

  const originalPerfNow = performance.now.bind(performance);
  performance.now = () => fakeNowMs;

  t.after(() => {
    performance.now = originalPerfNow;
  });

  function makePortPair() {
    let port1 = null;
    let port2 = null;
    port1 = {
      onmessage: null,
      postMessage(data) {
        if (port2 && typeof port2.onmessage === 'function') {
          port2.onmessage({ data: structuredClone(data) });
        }
      }
    };
    port2 = {
      onmessage: null,
      postMessage(data) {
        if (port1 && typeof port1.onmessage === 'function') {
          port1.onmessage({ data: structuredClone(data) });
        }
      }
    };
    return { mainPort: port1, workletPort: port2 };
  }

  let pendingPorts = null;

  globalThis.HTMLInputElement = MockInputElement;
  globalThis.HTMLSelectElement = MockSelectElement;
  globalThis.window = mockWindow;
  globalThis.document = mockDocument;
  globalThis.sampleRate = 48000;
  globalThis.requestAnimationFrame = (cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  globalThis.fetch = async (urlPath) => {
    const cleanRel = String(urlPath).split('?')[0].replace(/^\.\//, '');
    const fullPath = path.join(PROJECT_ROOT, cleanRel);
    try {
      const content = await fs.readFile(fullPath, 'utf8');
      return {
        ok: true,
        status: 200,
        text: async () => content
      };
    } catch {
      return {
        ok: false,
        status: 404,
        text: async () => ''
      };
    }
  };

  globalThis.AudioWorkletProcessor = class {
    constructor() {
      this.port = pendingPorts.workletPort;
    }
  };
  globalThis.registerProcessor = (name, ctor) => {
    registeredProcessorCtor = { name, ctor };
  };

  class MockAudioContext {
    constructor() {
      this.sampleRate = 48000;
      this.state = 'suspended';
      this.destination = { kind: 'speakers-destination' };
      activeAudioCtx = this;
      this.audioWorklet = {
        addModule: async (moduleUrl) => {
          workletModulesLoaded.push(moduleUrl);
          const cleanRel = String(moduleUrl).split('?')[0].replace(/^\.\//, '');
          const absUrl = pathToFileURL(path.join(PROJECT_ROOT, cleanRel)).href;
          await import(`${absUrl}?test=${Date.now()}`);
        }
      };
    }
    createGain() {
      createdForbiddenNodes.push('GainNode');
    }
    createBiquadFilter() {
      createdForbiddenNodes.push('BiquadFilterNode');
    }
    createBufferSource() {
      createdForbiddenNodes.push('AudioBufferSourceNode');
    }
    createAnalyser() {
      createdForbiddenNodes.push('AnalyserNode');
    }
    async resume() {
      this.state = 'running';
    }
    async suspend() {
      this.state = 'suspended';
    }
    async close() {
      this.state = 'closed';
    }
  }

  class MockAudioWorkletNode {
    constructor(_ctx, name, options) {
      assert.equal(name, registeredProcessorCtor.name);
      assert.equal(options.numberOfInputs, 0);
      assert.equal(options.numberOfOutputs, 1);
      assert.deepEqual(options.outputChannelCount, [2]);
      pendingPorts = makePortPair();
      this.port = pendingPorts.mainPort;
      activeProcessor = new registeredProcessorCtor.ctor();
      pendingPorts = null;
    }
    connect(dest) {
      connectedDestinationValid = dest === activeAudioCtx.destination;
    }
  }

  mockWindow.AudioContext = MockAudioContext;
  globalThis.AudioContext = MockAudioContext;
  globalThis.AudioWorkletNode = MockAudioWorkletNode;

  // Pump helper: intercala blocos de 128 amostras @ 48kHz + frames de UI @ 60Hz
  function pumpSystem(durationSeconds) {
    const totalBlocks = Math.max(1, Math.round((durationSeconds * 48000) / 128));
    const blockDtMs = (128 / 48000) * 1000;
    let nextRafAtMs = fakeNowMs;

    let maxAbsL = 0;
    let maxAbsR = 0;
    let sumSq = 0;
    let totalSamples = 0;
    let risingCrossings = 0;
    let prevSample = 0;
    let stereoMatches = true;
    let quantized8GridOk = true;
    const chL = new Float32Array(128);
    const chR = new Float32Array(128);

    for (let b = 0; b < totalBlocks; b++) {
      if (fakeNowMs >= nextRafAtMs && rafQueue.length > 0) {
        const q = rafQueue;
        rafQueue = [];
        for (const cb of q) {
          cb(fakeNowMs);
        }
        nextRafAtMs += 1000 / 60;
      }

      if (activeAudioCtx && activeAudioCtx.state === 'running' && activeProcessor) {
        activeProcessor.process([], [[chL, chR]]);
        for (let i = 0; i < 128; i++) {
          const sL = chL[i];
          const sR = chR[i];
          if (sL !== sR) stereoMatches = false;
          if (Math.abs(sL * 128 - Math.round(sL * 128)) > 1e-5) {
            quantized8GridOk = false;
          }
          const aL = Math.abs(sL);
          const aR = Math.abs(sR);
          if (aL > maxAbsL) maxAbsL = aL;
          if (aR > maxAbsR) maxAbsR = aR;
          sumSq += sL * sL;
          if (totalSamples > 0 && prevSample < 0 && sL >= 0) {
            risingCrossings++;
          }
          prevSample = sL;
          totalSamples++;
        }
      }

      fakeNowMs += blockDtMs;
    }

    // Drena o último RAF para atualizar DOM/telemetria com o telemetry mais recente
    if (rafQueue.length > 0) {
      const q = rafQueue;
      rafQueue = [];
      for (const cb of q) {
        cb(fakeNowMs);
      }
    }

    return {
      maxAbsL,
      maxAbsR,
      rms: totalSamples > 0 ? Math.sqrt(sumSq / totalSamples) : 0,
      risingCrossings,
      stereoMatches,
      quantized8GridOk,
      lastSampleL: prevSample
    };
  }

  async function flushAsync(ms = 25) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  // 1. Boot real do src/ui.js?v=3.0 (Fase 3: AUTO 6M, Jake Auto ON, LPF ON, 16-bit I2S)
  await import(`../src/ui.js?v=3.0&e2e=${Date.now()}`);
  pumpSystem(0.05);

  assert.equal(byId.get('idle-name').textContent, 'synthetic_idle (fallback)');
  assert.equal(byId.get('horn-meta').textContent, 'synthetic_horn (fallback)');
  assert.equal(byId.get('shifting-meta').textContent, 'synthetic_shifting (fallback)');
  assert.equal(byId.get('jakeBrake-meta').textContent, 'synthetic_jake_brake (fallback)');
  assert.equal(byId.get('horn-loop-badge').classList.contains('hidden'), false);
  assert.equal(byId.get('engine-state-pill').textContent, 'Estado: OFF');
  assert.equal(byId.get('gear-display').textContent, '1ª');
  assert.equal(byId.get('btn-gear-auto').classList.contains('is-active'), true);
  assert.equal(byId.get('btn-jake-auto').classList.contains('is-active'), true);
  assert.equal(byId.get('btn-lpf-toggle').classList.contains('is-active'), true);
  assert.equal(byId.get('btn-bits-16').classList.contains('is-active'), true);

  // 2. Botão Ligar / Desligar Áudio
  byId.get('btn-toggle-audio').click();
  await flushAsync(40);
  pumpSystem(0.05);

  assert.equal(
    byId.get('preset-feedback').classList.contains('is-error'),
    false,
    byId.get('preset-feedback').textContent
  );
  assert.equal(workletModulesLoaded[0], './src/dsp_processor.js?v=3.0');
  assert.equal(connectedDestinationValid, true);
  assert.equal(createdForbiddenNodes.length, 0);
  assert.equal(byId.get('btn-toggle-audio').textContent, 'Desligar Áudio');
  assert.equal(byId.get('dsp-status-pill').textContent, '48000 Hz | Bloco 128');

  byId.get('btn-toggle-audio').click();
  await flushAsync();
  assert.equal(byId.get('btn-toggle-audio').textContent, 'Ligar Áudio');
  assert.equal(byId.get('dsp-status-pill').textContent, '48000 Hz (pausado) | Bloco 128');

  byId.get('btn-toggle-audio').click();
  await flushAsync();
  assert.equal(byId.get('btn-toggle-audio').textContent, 'Desligar Áudio');

  // 3. Testar todos os presets reais (.h) de 10 canais via clique nos botões
  const presetBtns = mockDocument.querySelectorAll('[data-preset]');
  const presetById = new Map(presetBtns.map((b) => [b.dataset.preset, b]));

  for (const id of ['cat-3408', 'detroit-8v71', 'synthetic', 'scania-v8']) {
    presetById.get(id).click();
    await flushAsync();
    assert.equal(presetById.get(id).classList.contains('is-active'), true);
    assert.equal(byId.get('preset-feedback').classList.contains('is-error'), false);
  }
  assert.equal(byId.get('idle-name').textContent, 'ScaniaV8idle.h');
  assert.equal(byId.get('shifting-meta').textContent, 'ClunkingGearShifting.h');
  assert.equal(byId.get('jakeBrake-meta').textContent, 'ScaniaV8jakebrake.h');
  assert.equal(byId.get('horn-meta').textContent, 'ScaniaV8trainHorn.h');
  assert.equal(byId.get('horn-loop-badge').classList.contains('hidden'), false);
  assert.equal(byId.get('val-max-rpm').textContent, '290%');

  // 4. Botão Dar Partida -> Partida -> AirBrake -> Idle contínuo
  byId.get('btn-toggle-engine').click();
  await flushAsync();
  const startAudio = pumpSystem(0.3);
  assert.equal(byId.get('engine-state-pill').textContent, 'Estado: PARTIDA...');
  assert.ok(startAudio.maxAbsL > 0.05, `Start sem saída PCM: ${startAudio.maxAbsL}`);
  assert.equal(startAudio.stereoMatches, true);

  // Aguarda concluir Start (~1.22s) e entrar em RODANDO
  const transitionAudio = pumpSystem(1.1);
  assert.equal(byId.get('engine-state-pill').textContent, 'Estado: RODANDO');
  assert.ok(transitionAudio.maxAbsL > 0.1);

  // Entra em Neutro (N) para testar resposta direta Idle/Rev e eventos isolados
  byId.get('btn-gear-neutral').click();
  await flushAsync();
  assert.equal(byId.get('gear-display').textContent, 'N');
  pumpSystem(0.6);
  const idleAudio = pumpSystem(0.5);
  assert.ok(idleAudio.rms > 0.01, `Idle mudo: ${idleAudio.rms}`);
  assert.equal(byId.get('tel-current-rpm').textContent, '0');
  assert.equal(byId.get('tel-pitch').textContent, '1.00×');

  // 5. Aceleração pelo slider + tecla W em Neutro -> som realmente varia em frequência e energia
  const sliderThrottle = byId.get('slider-throttle');
  sliderThrottle.value = '100';
  sliderThrottle.dispatchEvent({ type: 'input' });

  const fullThrottleAudio = pumpSystem(0.7);
  assert.equal(byId.get('tel-current-rpm').textContent, '500');
  assert.equal(byId.get('tel-pitch').textContent, '2.90×');
  assert.equal(byId.get('tel-crossfade-text').textContent, 'Idle 0% | Rev 100%');
  assert.ok(
    fullThrottleAudio.risingCrossings > idleAudio.risingCrossings * 1.4,
    `Frequência/cruzamentos não subiram ao acelerar: idle=${idleAudio.risingCrossings}, full=${fullThrottleAudio.risingCrossings}`
  );
  assert.ok(
    fullThrottleAudio.rms > idleAudio.rms * 1.5,
    `Energia RMS não subiu ao acelerar: idle=${idleAudio.rms}, full=${fullThrottleAudio.rms}`
  );

  // Soltar rápido com tecla S -> dispara Wastegate automático com saída PCM
  mockWindow.dispatchEvent({ type: 'keydown', key: 's', code: 'KeyS', repeat: false });
  const decelAudio = pumpSystem(0.4);
  mockWindow.dispatchEvent({ type: 'keyup', key: 's', code: 'KeyS' });
  assert.ok(decelAudio.maxAbsL > 0.2);

  // Acelerar via tecla W e zerar com tecla 0 -> também dispara Wastegate automático
  mockWindow.dispatchEvent({ type: 'keydown', key: 'w', code: 'KeyW', repeat: false });
  pumpSystem(1.0);
  mockWindow.dispatchEvent({ type: 'keyup', key: 'w', code: 'KeyW' });
  pumpSystem(0.2); // vence cooldown de 1s somado ao tempo anterior
  mockWindow.dispatchEvent({ type: 'keydown', key: '0', code: 'Digit0', repeat: false });
  const autoWastegateAudio = pumpSystem(0.35);
  assert.equal(byId.get('val-throttle').textContent, '0%');
  assert.ok(autoWastegateAudio.maxAbsL > 0.25);

  // Espera motor voltar a marcha lenta e acabar wastegate
  pumpSystem(1.5);

  // 6. Testar TODOS os botões manuais de evento e atalhos com medição real na saída
  // 6a. Freio a Ar (botão + tecla F)
  byId.get('slider-idle-vol').value = '0';
  byId.get('slider-idle-vol').dispatchEvent({ type: 'input' });
  pumpSystem(0.05); // isola os eventos para provar que cada botão emite som próprio

  byId.get('btn-air-brake').click();
  await flushAsync();
  const airBtnAudio = pumpSystem(0.5);
  assert.ok(airBtnAudio.maxAbsL >= 0.45, `Botão Freio a Ar baixo: ${airBtnAudio.maxAbsL}`);
  pumpSystem(0.3);

  mockWindow.dispatchEvent({ type: 'keydown', key: 'f', code: 'KeyF', repeat: false });
  await flushAsync();
  const airKeyAudio = pumpSystem(0.5);
  assert.ok(airKeyAudio.maxAbsL >= 0.45, `Atalho F Freio a Ar baixo: ${airKeyAudio.maxAbsL}`);
  pumpSystem(0.3);

  // 6b. Freio de Estacionamento (botão + tecla P)
  byId.get('btn-parking-brake').click();
  await flushAsync();
  const parkBtnAudio = pumpSystem(0.8);
  assert.ok(parkBtnAudio.maxAbsL >= 0.45, `Botão Park Brake baixo: ${parkBtnAudio.maxAbsL}`);
  pumpSystem(2.6);

  mockWindow.dispatchEvent({ type: 'keydown', key: 'p', code: 'KeyP', repeat: false });
  await flushAsync();
  const parkKeyAudio = pumpSystem(0.8);
  assert.ok(parkKeyAudio.maxAbsL >= 0.45, `Atalho P Park Brake baixo: ${parkKeyAudio.maxAbsL}`);
  pumpSystem(2.6);

  // 6c. Wastegate manual (botão + tecla G) mesmo em marcha lenta
  byId.get('btn-wastegate').click();
  await flushAsync();
  const wgBtnAudio = pumpSystem(0.6);
  assert.ok(wgBtnAudio.maxAbsL >= 0.45, `Botão Wastegate baixo: ${wgBtnAudio.maxAbsL}`);
  pumpSystem(0.6);

  mockWindow.dispatchEvent({ type: 'keydown', key: 'g', code: 'KeyG', repeat: false });
  await flushAsync();
  const wgKeyAudio = pumpSystem(0.6);
  assert.ok(wgKeyAudio.maxAbsL >= 0.45, `Atalho G Wastegate baixo: ${wgKeyAudio.maxAbsL}`);
  pumpSystem(0.6);

  // 6d. Buzina (pointerdown/up + tecla Espaço) com loop contínuo e release até silêncio
  byId.get('btn-horn').dispatchEvent({ type: 'pointerdown' });
  await flushAsync();
  assert.equal(byId.get('btn-horn').classList.contains('is-active'), true);
  const hornHoldAudio = pumpSystem(1.2); // mais longo que 0.62 s do arquivo -> prova HORN_LOOP ativo
  assert.ok(hornHoldAudio.rms > 0.1, `Buzina sustentada falhou: ${hornHoldAudio.rms}`);
  byId.get('btn-horn').dispatchEvent({ type: 'pointerup' });
  await flushAsync();
  assert.equal(byId.get('btn-horn').classList.contains('is-active'), false);
  const hornTailAudio = pumpSystem(0.7);
  assert.equal(Math.abs(hornTailAudio.lastSampleL), 0, 'Buzina não silenciou após soltar');

  mockWindow.dispatchEvent({ type: 'keydown', key: ' ', code: 'Space', repeat: false });
  await flushAsync();
  const hornSpaceAudio = pumpSystem(0.4);
  assert.ok(hornSpaceAudio.maxAbsL > 0.3);
  mockWindow.dispatchEvent({ type: 'keyup', key: ' ', code: 'Space' });
  pumpSystem(0.7);

  // Restaura Idle Vol e testa Fase 3 completa (6 Marchas OD, Redução 6ª->3ª, Relações, Jake, LPF e 8/16-bit)
  byId.get('slider-idle-vol').value = '80';
  byId.get('slider-idle-vol').dispatchEvent({ type: 'input' });

  // 7A. Câmbio Automático 6 Marchas (1ª -> 6ª Overdrive) com saída PCM
  byId.get('btn-gear-auto').click();
  await flushAsync();
  assert.equal(byId.get('btn-gear-auto').classList.contains('is-active'), true);
  assert.equal(byId.get('gear-display').textContent, '1ª');

  sliderThrottle.value = '100';
  sliderThrottle.dispatchEvent({ type: 'input' });
  for (let i = 0; i < 22; i++) {
    pumpSystem(0.5);
  }
  assert.equal(byId.get('gear-display').textContent, '6ª OD');
  const cruiseSpeedKmh = parseInt(byId.get('val-speed-kmh').textContent, 10);
  assert.ok(cruiseSpeedKmh > 90, `Velocidade em 6ª OD baixa: ${cruiseSpeedKmh} km/h`);

  // 7B. Redução múltipla direta (6ª OD -> 3ª via tecla '3') com acelerador zerado: giro + pitch gritam
  sliderThrottle.value = '0';
  sliderThrottle.dispatchEvent({ type: 'input' });
  mockWindow.dispatchEvent({ type: 'keydown', key: '3', code: 'Digit3', repeat: false });
  await flushAsync();
  const screamAudio = pumpSystem(0.35);
  assert.equal(byId.get('btn-gear-manual').classList.contains('is-active'), true);
  assert.equal(byId.get('gear-display').textContent, '3ª');
  assert.ok(Number(byId.get('tel-current-rpm').textContent) > 450, 'Giro não subiu forte na redução 6->3');
  assert.ok(parseFloat(byId.get('tel-pitch').textContent) > 2.5, 'Pitch não disparou na redução 6->3');
  assert.ok(screamAudio.rms > 0.04, `Grito na redução mudo: ${screamAudio.rms}`);

  // Botões +/- e atalho A + sliders de relação de marcha
  byId.get('btn-gear-up').click();
  assert.equal(byId.get('gear-display').textContent, '4ª');
  mockWindow.dispatchEvent({ type: 'keydown', key: 'a', code: 'KeyA', repeat: false });
  assert.equal(byId.get('gear-display').textContent, '3ª');

  byId.get('ratio-gear-6').value = '0.68';
  byId.get('ratio-gear-6').dispatchEvent({ type: 'input' });
  assert.equal(byId.get('val-ratio-6').textContent, '0.68×');
  byId.get('btn-reset-ratios').click();
  assert.equal(byId.get('val-ratio-6').textContent, '0.78×');

  // 7C. Jake Brake manual (tecla J) + toggle Jake Auto
  mockWindow.dispatchEvent({ type: 'keydown', key: 'j', code: 'KeyJ', repeat: false });
  await flushAsync();
  assert.equal(byId.get('btn-jake-brake').classList.contains('is-active'), true);
  const jakeAudio = pumpSystem(0.25);
  assert.ok(jakeAudio.maxAbsL > 0.15, `Jake Brake mudo: ${jakeAudio.maxAbsL}`);
  mockWindow.dispatchEvent({ type: 'keyup', key: 'j', code: 'KeyJ' });
  assert.equal(byId.get('btn-jake-brake').classList.contains('is-active'), false);

  byId.get('btn-jake-auto').click();
  assert.equal(byId.get('btn-jake-auto').textContent, 'Jake Auto: OFF');
  byId.get('btn-jake-auto').click();
  assert.equal(byId.get('btn-jake-auto').textContent, 'Jake Auto: ON');

  // 7D. LPF Dinâmico ON/BYPASS + quantização 8-bit DAC vs 16-bit I2S
  byId.get('btn-lpf-toggle').click();
  pumpSystem(0.05);
  assert.equal(byId.get('btn-lpf-toggle').textContent, 'LPF Dinâmico: BYPASS');
  assert.equal(byId.get('tel-lpf-cutoff').textContent, 'BYPASS');
  byId.get('btn-lpf-toggle').click();
  pumpSystem(0.05);
  assert.equal(byId.get('btn-lpf-toggle').textContent, 'LPF Dinâmico: ON');

  byId.get('btn-gear-neutral').click();
  sliderThrottle.value = '100';
  sliderThrottle.dispatchEvent({ type: 'input' });
  pumpSystem(0.5);

  byId.get('btn-bits-8').click();
  await flushAsync();
  const eightBitAudio = pumpSystem(0.25);
  assert.equal(byId.get('btn-bits-8').classList.contains('is-active'), true);
  assert.equal(byId.get('tel-bit-depth').textContent, '8-bit DAC');
  assert.equal(eightBitAudio.quantized8GridOk, true, 'Saída 8-bit não respeitou passos de 1/128');

  byId.get('btn-bits-16').click();
  pumpSystem(0.1);
  assert.equal(byId.get('tel-bit-depth').textContent, '16-bit I2S');

  // 7. Proteção de Pico (HARD vs SOFT) + Drive + Hold
  const driveSlider = byId.get('slider-clip-drive');
  driveSlider.value = '2.5';
  driveSlider.dispatchEvent({ type: 'input' });
  assert.equal(byId.get('val-clip-drive').textContent, '2.50×');

  byId.get('btn-clip-hard').click();
  const hardAudio = pumpSystem(0.25);
  assert.equal(byId.get('btn-clip-hard').classList.contains('is-active'), true);
  assert.equal(byId.get('clip-indicator').classList.contains('is-clipping'), true);
  assert.equal(hardAudio.maxAbsL, 1.0);

  byId.get('btn-clip-soft').click();
  const softAudio = pumpSystem(0.25);
  assert.equal(byId.get('btn-clip-soft').classList.contains('is-active'), true);
  assert.equal(byId.get('clip-indicator').classList.contains('is-soft-limiting'), true);
  assert.ok(softAudio.maxAbsL <= 1.0 && softAudio.maxAbsL > 0.7);

  // Botão Hold
  byId.get('btn-scope-hold').click();
  assert.equal(byId.get('btn-scope-hold').textContent, 'Retomar (Live)');
  byId.get('btn-scope-hold').click();
  assert.equal(byId.get('btn-scope-hold').textContent, 'Congelar (Hold)');

  // 8. Desligamento suave (STOPPING -> PARKING_BRAKE -> OFF)
  driveSlider.value = '1.0';
  driveSlider.dispatchEvent({ type: 'input' });
  byId.get('btn-toggle-engine').click();
  await flushAsync();
  assert.equal(byId.get('engine-state-pill').textContent, 'Estado: DESLIGANDO...');

  const stopPhase1 = pumpSystem(0.7);
  const stopPhase2 = pumpSystem(0.7);
  assert.ok(stopPhase1.rms > 0.02, `Stopping mudo no início: ${stopPhase1.rms}`);
  assert.ok(stopPhase2.rms > 0.005, `Stopping apagou cedo demais: ${stopPhase2.rms}`);
  assert.ok(
    stopPhase2.rms < stopPhase1.rms,
    `Volume do stopping não atenuou suavemente: p1=${stopPhase1.rms}, p2=${stopPhase2.rms}`
  );

  // Aguarda concluir Stopping (1.8s total) -> FREIO ESTAC. com áudio -> OFF em silêncio
  const stopTail = pumpSystem(0.6);
  assert.equal(byId.get('engine-state-pill').textContent, 'Estado: FREIO ESTAC.');
  assert.ok(stopTail.maxAbsL >= 0.45, `Parking brake pós-stop baixo: ${stopTail.maxAbsL}`);

  pumpSystem(3.5);
  assert.equal(byId.get('engine-state-pill').textContent, 'Estado: OFF');
  const offSilence = pumpSystem(0.2);
  assert.equal(offSilence.maxAbsL, 0, 'Saída deveria estar em silêncio absoluto após OFF');

  // 9. Todos os controles de sliders e select de cilindros respondendo ao DOM
  const selectKnock = byId.get('select-knock-mode');
  for (const mode of ['V8_468', 'R6', 'R6_2', 'V2', 'FLAT', 'V8']) {
    selectKnock.value = mode;
    selectKnock.dispatchEvent({ type: 'change' });
    assert.equal(selectKnock.value, mode);
  }

  const sliderChecks = [
    ['slider-max-rpm', '350', 'val-max-rpm', '350%'],
    ['slider-acc', '5', 'val-acc', '5'],
    ['slider-dec', '4', 'val-dec', '4'],
    ['slider-rev-switch', '120', 'val-rev-switch', '120'],
    ['slider-idle-end', '420', 'val-idle-end', '420'],
    ['slider-idle-vol', '95', 'val-idle-vol', '95%'],
    ['slider-rev-vol', '110', 'val-rev-vol', '110%'],
    ['slider-master-vol', '100', 'val-master-vol', '100%'],
    ['slider-knock-vol', '500', 'val-knock-vol', '500%'],
    ['slider-knock-interval', '6', 'val-knock-interval', '6'],
    ['slider-knock-adaptive', '40', 'val-knock-adaptive', '40%'],
    ['slider-knock-start', '80', 'val-knock-start', '80'],
    ['slider-jake-vol', '180', 'val-jake-vol', '180%'],
    ['slider-shifting-vol', '190', 'val-shifting-vol', '190%'],
    ['slider-lpf-min', '700', 'val-lpf-min', '700 Hz'],
    ['slider-lpf-max', '6200', 'val-lpf-max', '6200 Hz'],
    ['slider-clip-drive', '1.75', 'val-clip-drive', '1.75×'],
    ['ratio-gear-1', '4.10', 'val-ratio-1', '4.10×'],
    ['ratio-gear-2', '2.85', 'val-ratio-2', '2.85×'],
    ['ratio-gear-3', '2.05', 'val-ratio-3', '2.05×'],
    ['ratio-gear-4', '1.45', 'val-ratio-4', '1.45×'],
    ['ratio-gear-5', '1.05', 'val-ratio-5', '1.05×']
  ];
  for (const [sliderId, newVal, outId, expectedText] of sliderChecks) {
    const sl = byId.get(sliderId);
    sl.value = newVal;
    sl.dispatchEvent({ type: 'input' });
    assert.equal(byId.get(outId).textContent, expectedText, `${sliderId} falhou`);
  }

  assert.ok(byId.get('oscilloscope-canvas').getContext('2d').drawCalls > 10);
});
