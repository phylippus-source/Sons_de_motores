# Diesel Engine Sound Simulator — Clean-Room Lab (PC → ESP32)

**Language / Idioma:** [English](#english) · [Português Brasileiro](#portugues-brasileiro)

---

<a id="english"></a>

## English

A browser-based **Clean-Room** diesel engine sound workbench built with **HTML, Vanilla ES Modules, and `AudioWorklet` DDS**. Rather than acting solely as a web toy, it is engineered as a mathematical and DSP validation bench whose physics and sample-by-sample audio modules mirror a 1:1 future port to **C++ on the ESP32** (I2S/DMA or internal 8-bit DAC).

### Table of Contents (EN)

- [Overview & Clean-Room Rules](#overview--clean-room-rules)
- [Modular Architecture](#modular-architecture)
- [Implemented Features](#implemented-features)
- [Project Structure](#project-structure)
- [Running Locally & Tests](#running-locally--tests)
- [Roadmap](#roadmap)
- [Credits & License Context](#credits--license-context)

---

### What's New in v1.5.0

- **15 Total Presets (11 New 4-Stroke Gasoline Profiles):** Added grouped presets for NASCAR/track V8 (`Chevy LS3 6.2 V8 (NASCAR)`), classic & modern American V8s (`Mustang 1965 V8`, `Chevy Nova V8`, `Chevy 468 Big Block V8`, `Rubicon HEMI 392 V8`, `Trackhawk V8`), high-rev sports cars (`LaFerrari V12`, `Jaguar XJS V12`, `MGB GT V8`), and street 4/6-cylinder 4-stroke engines (`VW Fusca Boxer 4T`, `Land Cruiser FJ40 6L`).
- **Grouped Preset Bar & Expanded Tuning Ranges:** Separated UI buttons into **Diesel Pesado** and **Gasolina 4T** groups and aligned slider limits with `src/physics.js` (`MAX_RPM_PERCENTAGE` up to `450%`, `Knock Vol %` up to `800%`, `Knock Start Pt` up to `450`).
- **Windows One-Click Launcher (`abrir_simulador.bat`):** Launches `serve.py 8000` (if not already listening) and opens `http://127.0.0.1:8000` in a new browser tab.
- **Phase 4 ESP32 + L298N Hardware Plan (`PLANO_FASE4_ESP32_HARDWARE.md`):** Electrical isolation (`2S 18650` + BMS + dedicated 5V buck), DAC `GPIO25` → `PAM8403` RC conditioning, dual-core architecture, TT 6V DC motor inertia/coast-shift control via `L298N`, and `ESP-NOW`/`Bluetooth` failsafe design.

---

### Overview & Clean-Room Rules

To keep the JavaScript prototype directly translatable to embedded C++, the codebase enforces strict Clean-Room and Clean Architecture constraints:

1. **Zero High-Level Web Audio DSP Nodes:** No `GainNode`, `BiquadFilterNode`, `AudioBufferSourceNode`, or `WaveShaperNode` is used for pitch shifting, filtering, or mixing. Every sample is computed manually inside `DieselDspEngine.renderBlock()` (verified by `tests/e2e_ui_audio.test.js`).
2. **Fixed-Block Processing (I2S/DMA Mirror):** Audio renders in fixed 128-sample blocks inside a dedicated `AudioWorkletProcessor` thread (`src/dsp_processor.js`) with **zero dynamic memory allocation** in the audio loop.
3. **Physics vs. Audio Separation:** Vehicle physics (`src/physics.js`) runs in the UI frame loop (`requestAnimationFrame`, clamped `dt <= 0.05 s`, scaled to a `2 ms` reference tick and `0.5 ms` throttle fader tick), while the DSP engine (`src/dsp_engine.js`) runs at the fixed hardware sample rate (`AudioContext.sampleRate`).
4. **Core Independence:** `h_parser.js`, `physics.js`, and `dsp_engine.js` have **zero dependencies on the DOM or Web Audio API**, allowing deterministic execution directly in Node.js tests.

---

### Modular Architecture

| Module | Responsibility | Target ESP32 Equivalent |
| :--- | :--- | :--- |
| [`src/h_parser.js`](src/h_parser.js) | Parses C/C++ `.h` sound headers (`signed char[]` / `int8_t[]`, `sampleRate`, `sampleCount`, `HORN_LOOP` metadata) and generates 10 synthetic fallback waveforms. | Static PROGMEM / flash audio tables |
| [`src/physics.js`](src/physics.js) | Engine state machine, `reMap` throttle curves, `acc`/`dec` inertia, 6-speed overdrive virtual gearbox, Jake Brake, and event sequence triggers. | `loop()` / vehicle dynamics task |
| [`src/dsp_engine.js`](src/dsp_engine.js) | 10-channel DDS phase accumulator with linear interpolation, synchronized Diesel Knock, 2-pole IIR dynamic LPF, Padé `tanh` soft clipper, and 8/16-bit quantizer. | I2S / DAC DMA `AudioTask` / ISR |
| [`src/dsp_processor.js`](src/dsp_processor.js) | Thin `AudioWorkletProcessor` adapter (`diesel-dsp-processor`) with pre-allocated 512-sample scope ring buffer and telemetry posting. | DMA buffer callback |
| [`src/ui.js`](src/ui.js) | Dashboard bindings, drag-and-drop `.h` loaders, preset loader, keyboard shortcuts, live telemetry, and 2D `<canvas>` oscilloscope + transfer curve plotter. | Host bench instrumentation (PC only) |

---

### Implemented Features

#### 1. `.h` Header Parser & 10-Channel Synthetic Fallback (`src/h_parser.js`)
- Strips C/C++ block and line comments (`stripCComments`).
- Parses `sampleRate`, optional `sampleCount` (warns if missing or mismatched), and `const signed char` / `int8_t` arrays (with optional `PROGMEM`), clamping samples to `[-128, 127]` as `Int8Array`.
- Extracts continuous loop metadata (`#define HORN_LOOP`, `SIREN_LOOP`, or `REVERSING_LOOP` combined with `loopBegin` / `loopEnd`).
- **`createSyntheticSoundPack()`** generates deterministic, near-zero-DC fallback waves at `22050 Hz` for all 10 channels (`idle`, `rev`, `start`, `knock`, `wastegate`, `airBrake`, `parkingBrake`, `horn` with loop points, `shifting`, and `jakeBrake`), allowing immediate testing without external `.h` files.

#### 2. Vehicle Physics & 6-Speed Overdrive Gearbox (`src/physics.js`)
- **State Machine (`ENGINE_STATE`):** `OFF` → `STARTING` → `RUNNING` → `STOPPING` (smooth pitch/gain decay) → `PARKING_BRAKE` → `OFF`.
- **Throttle & Inertia:** `reMap()` piecewise linear interpolation (`CURVE_LINEAR_HEAVY_TRUCK` over `0..500` internal RPM, `OVER_REV_MAX_RPM = 580`), configurable `acc`/`dec` inertia, throttle fader, `Idle ↔ Rev` crossfade (`revSwitchPoint`, `idleEndPoint`, `idleVolumeProportionPercentage`), and DDS playback rate mapping (`computePlaybackRate`).
- **6-Speed Virtual Gearbox (`AUTO`, `MANUAL`, `DIRECT`/Neutral):**
  - Default gear ratios `[0, 3.8, 2.7, 1.95, 1.42, 1.0, 0.78]` (6th gear Overdrive), individually tunable in UI (`0.45×` to `6.0×` via `setGearRatio`).
  - Simulates 1st-gear launch clutch slip (`launchSlip`), shift duration, automatic upshift/downshift + full-throttle kickdown, and **multi-gear downshifts** (e.g., `6th → 3rd`) producing transient over-rev (`overRevActive`) and boosted `rev` energy.
- **Discrete Events & Engine Braking:**
  - `start`, `airBrake` (auto post-start + manual), `parkingBrake` (auto post-stop + manual), `shifting`, sustained looped `horn`.
  - Automatic `wastegate` blow-off on sudden throttle lift (`wastegateDropThreshold`, cooldown, latched gain factor, suppressed during downshifts).
  - **Jake Brake:** manual hold or automatic (`jakeBrakeAuto`) when coasting (`throttlePercent <= 5%`, `currentRpm >= jakeBrakeMinRpm`, `virtualSpeed > 25`), applying extra deceleration drag and muting Diesel Knock.

#### 3. Sample-by-Sample DSP Engine (`src/dsp_engine.js`)
- **10 Audio Channels:**
  - Variable-pitch DDS loops (linear interpolation): `idle`, `rev`, `jakeBrake`.
  - Fixed-rate one-shots (linear interpolation): `start`, `knock`, `wastegate`, `airBrake`, `parkingBrake`, `shifting`.
  - Fixed-rate sustained loop: `horn` (loops `loopBegin..loopEnd` while active, plays release tail to end upon release).
- **Synchronized Diesel Knock:** Triggered in phase with the `idle` cycle (`knockInterval`), with per-cylinder adaptive gain accentuation (`V8`, `V8_468`, `R6`, `R6_2`, `V2`, `FLAT`).
- **Parameter Smoothing:** ~`5 ms` per-sample exponential smoothing (`smoothCoeff`) on playback rate, channel gains, master gain, clip drive, Jake Brake crossfade, and LPF alpha.
- **Dynamic 2-Pole Cascaded IIR Low-Pass Filter:** Cutoff frequency modulated exponentially between `lpfMinCutoffHz` (`900 Hz` default) and `lpfMaxCutoffHz` (`7500 Hz` default) according to `engineLoad`, RPM, over-rev, and Jake Brake state (toggleable `ON` / `BYPASS`).
- **Peak Protection (`HARD` vs. `SOFT` Clipping):**
  - `hardClipSample`: `constrain` to `[-1.0, 1.0]`.
  - `softClipSample`: C1-continuous Padé rational approximation of `tanh(x)` (`x * (27 + x²) / (27 + 9x²)` for `|x| < 3`, clamped outside), portable to ESP32 C++ without `exp()`.
- **Output Quantization (`8-bit` vs. `16-bit`):** Simulates internal ESP32 **8-bit DAC** (128 levels) vs. **16-bit I2S MAX98357A** (32768 levels) and reports block quantization error RMS (`quantErrorRms`).

#### 4. Workbench UI, Presets & Real-Time Oscilloscope (`index.html`, `src/ui.js`)
- **Channel Loaders & 15 Grouped Presets:** 10 drag-and-drop / file-picker slots plus 15 one-click presets split into **Heavy Diesel** (`Fallback Sintético`, `Scania V8 (1000 HP)`, `CAT 3408 V8`, `Detroit 8V71 (Kenworth)`) and **4-Stroke Gasoline** (`Chevy LS3 6.2 V8 (NASCAR)`, `Mustang 1965 V8`, `Chevy Nova V8`, `Chevy 468 Big Block V8`, `Rubicon HEMI 392 V8`, `Trackhawk V8`, `LaFerrari V12`, `Jaguar XJS V12`, `MGB GT V8`, `VW Fusca Boxer 4T`, `Land Cruiser FJ40 6L`), with `MAX_RPM_PERCENTAGE` up to `450%`, `Knock Vol` up to `800%`, and `Knock Start Pt` up to `450`. *(Note: The 14 real `.h` presets fetch headers from `./referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/`, which is gitignored; without that local reference folder, the bench runs via the built-in 10-channel synthetic pack or user-dropped `.h` files.)*
- **Live Telemetry & Active Channel Pills:** Displays internal/target/equivalent RPM, DDS pitch multiplier, engine load, current gear & speed (`km/h`), LPF cutoff, DAC/I2S bit depth, pre/post peak `%`, clipped sample count, and `Idle ↔ Rev` crossfade bar.
- **Oscilloscope + Transfer Curve (`<canvas>`):** Rising zero-crossing synchronized waveform (256 visible samples, Hold toggle, color-coded for normal / hard-clip / soft-limit) alongside a live `In × Out` transfer curve comparing `HARD` vs. `SOFT` clipping with the real-time operating dot.
- **Keyboard Shortcuts:** `W`/`↑` (throttle up), `S`/`↓` (throttle down), `0` (idle), `E` (start/stop engine), `Space` (horn), `F` (air brake), `G` (wastegate), `P` (parking brake), `J` (manual Jake Brake), `A`/`D` (shift down/up), `1`–`6` (direct gear), `N` (neutral / direct mode).

---

### Project Structure

```text
Sons_de_motores/
├── index.html                    # Workbench UI layout (4 panels + grouped presets + canvas)
├── styles.css                    # Dark instrumentation theme & responsive grid
├── package.json                  # Project metadata (v1.5.0) & npm scripts (test, serve)
├── serve.py                      # Local no-cache HTTP server (AudioWorklet + ESM)
├── abrir_simulador.bat           # Windows 1-click launcher (starts serve.py + opens tab)
├── diretrizes_simulador.md       # Clean-Room architectural & engineering guidelines
├── PLANO_FASE4_ESP32_HARDWARE.md # Phase 4 ESP32 + PAM8403 + L298N + 2S 18650 hardware plan
├── .gitignore                    # Ignores local referencia/ clone and OS/editor files
├── src/
│   ├── h_parser.js             # .h sound header parser & 10-channel synthetic generators
│   ├── physics.js              # Engine state machine, curves, 6-speed OD gearbox & events
│   ├── dsp_engine.js           # Sample-by-sample DDS, knock, IIR LPF, Padé clipper & DAC
│   ├── dsp_processor.js        # AudioWorkletProcessor adapter & scope ring telemetry
│   └── ui.js                   # UI state, presets, keyboard shortcuts & oscilloscope canvas
└── tests/
    ├── mvp.test.js             # Phase 1 tests (parser, reMap, inertia, DDS, stress)
    ├── phase2.test.js          # Phase 2 tests (HORN_LOOP, state machine, knock, clipping)
    ├── phase3.test.js          # Phase 3 tests (6-speed OD, Jake Brake, IIR LPF, 8/16-bit)
    └── e2e_ui_audio.test.js    # Mocked DOM + AudioWorklet end-to-end harness
```

---

### Running Locally & Tests

#### Run the Workbench
Browsers require HTTP/HTTPS (not `file://`) to load `AudioWorklet` and ES Modules.

On **Windows**, double-click [`abrir_simulador.bat`](abrir_simulador.bat) (it starts `serve.py` if port `8000` is idle and opens `http://127.0.0.1:8000` in a new browser tab), or start manually with Python:

```powershell
python serve.py 8000
# or via npm:
npm run serve
```

Then open `http://127.0.0.1:8000` in your browser. To enable the 14 real `.h` vehicle presets locally, clone the gitignored reference sound library once:

```powershell
git clone --depth 1 https://github.com/TheDIYGuy999/Rc_Engine_Sound_ESP32.git referencia/Rc_Engine_Sound_ESP32
```

#### Run Tests
Requires **Node.js** (built-in `node:test` runner, zero external npm dependencies):

```powershell
node --test
# or:
npm test
```

> **Note on Reference `.h` Tests:** The suite contains 28 tests across 4 files. All 20 standalone unit tests (synthetic waveforms, physics, 6-speed gearbox, DDS, IIR LPF, clipping, 8/16-bit quantization) run with zero external assets. The 8 integration tests that read real `.h` headers expect the gitignored local reference repository at `referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/`.

---

### Roadmap

- [x] **Phase 1 — MVP:** `.h` parser, synthetic fallback, fixed-rate DDS with linear interpolation, `Idle` + `Rev` mix, basic physics, and oscilloscope.
- [x] **Phase 2 — Discrete Events & Peak Protection:** Engine state machine (`STARTING`/`STOPPING`/`PARKING_BRAKE`), cycle-synced `Diesel Knock` with cylinder profiles, `Wastegate`, `Air Brake`, looped `Horn`, and Padé `softClipSample` vs. `hardClipSample` + transfer curve.
- [x] **Phase 3 — Advanced Realism:** 6-speed virtual gearbox (configurable ratios, 6th Overdrive, kickdown, multi-gear downshift over-rev), `Jake Brake` (manual/auto), 2-pole dynamic IIR LPF, and 8-bit DAC vs. 16-bit I2S simulation.
- [ ] **Phase 4 — ESP32 C++ Port:** 1:1 Clean-Room translation of `physics` and `dsp_engine` to embedded C++ targeting ESP32 I2S/DMA (`MAX98357A`) or internal DAC.

---

### Credits & License Context

- **Original Inspiration & Audio Concepts:** Based on the architecture, sound synthesis concepts, and `.h` audio header format of [**`Rc_Engine_Sound_ESP32`**](https://github.com/TheDIYGuy999/Rc_Engine_Sound_ESP32) by **TheDIYGuy999**. All credits for the original conception and sound packs belong to the original author and contributors.
- **Educational Purpose:** Strictly educational and experimental Clean-Room study project with no commercial purpose.

---

<a id="portugues-brasileiro"></a>

## Português Brasileiro

Bancada de simulação **Clean-Room** de som de motor a diesel no navegador (**HTML + ES Modules + `AudioWorklet` DDS**). O projeto não tem como objetivo ser apenas um simulador web, mas sim uma bancada rápida para validar matematicamente a física veicular e o processamento DSP amostra por amostra antes do porte **1:1 para C++ no ESP32** (I2S/DMA ou DAC interno de 8 bits).

### Índice (PT-BR)

- [Visão Geral e Regras Clean-Room](#visão-geral-e-regras-clean-room)
- [Arquitetura Modular](#arquitetura-modular)
- [Recursos Implementados](#recursos-implementados)
- [Estrutura de Arquivos](#estrutura-de-arquivos)
- [Execução Local e Testes](#execução-local-e-testes)
- [Roadmap](#roadmap-pt)
- [Créditos e Finalidade](#créditos-e-finalidade)

---

### Novidades da Versão 1.5.0

- **15 Presets Totais (11 Novos Motores 4T a Gasolina):** Adicionados perfis prontos para V8 de pista/NASCAR (`Chevy LS3 6.2 V8 (NASCAR)`), Muscle V8 americanos (`Mustang 1965 V8`, `Chevy Nova V8`, `Chevy 468 Big Block V8`, `Rubicon HEMI 392 V8`, `Trackhawk V8`), esportivos de giro alto (`LaFerrari V12`, `Jaguar XJS V12`, `MGB GT V8`) e passeio 4/6 cilindros (`VW Fusca Boxer 4T`, `Land Cruiser FJ40 6L`).
- **UI Agrupada e Sliders Expandidos:** Barra separada em **Diesel Pesado (Caminhões)** e **Gasolina 4T — Pista, Muscle, Esportivos & Passeio**, alinhando os limites da interface com `src/physics.js` (`MAX_RPM_PERCENTAGE` até `450%`, `Knock Vol %` até `800%`, `Knock Start Pt` até `450`).
- **Inicializador Windows (`abrir_simulador.bat`):** Sobe o `serve.py 8000` (se ainda não estiver ativo) e abre `http://127.0.0.1:8000` em uma nova aba do navegador.
- **Plano Técnico da Fase 4 (`PLANO_FASE4_ESP32_HARDWARE.md`):** Arquitetura dual-core no `ESP32` (`Arduino IDE`) com `PAM8403` no DAC `GPIO25`, ponte H `L298N` + motor DC TT 6V (inércia + *coast* na troca de marcha + compensação de *stiction*), alimentado por `2S 18650` + BMS + buck `5 V` dedicado e controle `ESP-NOW`/`Bluetooth`.

---

### Visão Geral e Regras Clean-Room

Para garantir tradução direta do protótipo JavaScript para C++ embarcado, o projeto segue regras rígidas de *Clean-Room Design* e *Clean Architecture*:

1. **Zero Nós Prontos de Web Audio para DSP:** É proibido usar `GainNode`, `BiquadFilterNode`, `AudioBufferSourceNode` ou `WaveShaperNode` para variar *pitch*, filtrar ou mixar. Toda a matemática ocorre manualmente, amostra por amostra, em `DieselDspEngine.renderBlock()` (validado pelo teste `tests/e2e_ui_audio.test.js`).
2. **Processamento em Blocos Fixos (Espelho de DMA I2S):** O áudio é renderizado em blocos de 128 amostras dentro de uma thread dedicada de `AudioWorkletProcessor` (`src/dsp_processor.js`), com **zero alocação dinâmica de memória** no loop de áudio.
3. **Separação entre Física e Áudio:** A física (`src/physics.js`) roda em baixa frequência na UI (`requestAnimationFrame`, `dt` limitado a `0,05 s`, normalizado para *ticks* de referência de `2 ms` e *throttle fader* de `0,5 ms`), enquanto o DSP (`src/dsp_engine.js`) roda na taxa fixa do hardware (`AudioContext.sampleRate`).
4. **Independência do Núcleo:** `h_parser.js`, `physics.js` e `dsp_engine.js` possuem **zero dependências de DOM ou Web Audio API**, permitindo validação determinística direta via Node.js.

---

### Arquitetura Modular

| Módulo | Responsabilidade | Equivalente no ESP32 |
| :--- | :--- | :--- |
| [`src/h_parser.js`](src/h_parser.js) | Lê headers `.h` (`signed char[]` / `int8_t[]`, `sampleRate`, `sampleCount`, metadados `HORN_LOOP`) e gera 10 ondas sintéticas de *fallback*. | Tabelas estáticas em Flash / `PROGMEM` |
| [`src/physics.js`](src/physics.js) | Máquina de estados do motor, curva `reMap`, inércia `acc`/`dec`, câmbio virtual 6M com Overdrive, Jake Brake e gatilhos de eventos. | `loop()` / tarefa de dinâmica veicular |
| [`src/dsp_engine.js`](src/dsp_engine.js) | Acumulador de fase DDS (10 canais) com interpolação linear, Diesel Knock sincronizado, LPF IIR 2 polos dinâmico, *soft clipping* Padé e quantizador 8/16 bits. | `AudioTask` / ISR de I2S DMA ou DAC |
| [`src/dsp_processor.js`](src/dsp_processor.js) | Adaptador fino `AudioWorkletProcessor` (`diesel-dsp-processor`) com *ring buffer* pré-alocado de 512 amostras para telemetria do osciloscópio. | Callback de preenchimento do buffer DMA |
| [`src/ui.js`](src/ui.js) | Painel de controle, *drag-and-drop* de `.h`, presets, atalhos de teclado, telemetria e osciloscópio + curva de transferência em `<canvas>`. | Instrumentação exclusiva da bancada PC |

---

### Recursos Implementados

#### 1. Parser de Headers `.h` e Fallback Sintético de 10 Canais (`src/h_parser.js`)
- Remove comentários de linha e bloco C/C++ (`stripCComments`).
- Extrai `sampleRate`, `sampleCount` opcional (emite aviso caso ausente ou divergente) e arrays `const signed char` / `int8_t` (com suporte a `PROGMEM`), aplicando *clamp* para `[-128, 127]` em `Int8Array`.
- Reconhece metadados de sustentação contínua (`#define HORN_LOOP`, `SIREN_LOOP` ou `REVERSING_LOOP` junto de `loopBegin` e `loopEnd`).
- **`createSyntheticSoundPack()`** sintetiza ondas determinísticas (a `22050 Hz` e DC próximo de zero) para todos os 10 canais (`idle`, `rev`, `start`, `knock`, `wastegate`, `airBrake`, `parkingBrake`, `horn` com pontos de loop, `shifting` e `jakeBrake`), permitindo testar toda a bancada sem arquivos `.h` externos.

#### 2. Física do Motor e Câmbio Virtual de 6 Marchas (`src/physics.js`)
- **Máquina de Estados (`ENGINE_STATE`):** `OFF` → `STARTING` → `RUNNING` → `STOPPING` (desaceleração contínua com atenuação suave) → `PARKING_BRAKE` → `OFF`.
- **Aceleração e Inércia:** Interpolação linear por segmentos `reMap()` (`CURVE_LINEAR_HEAVY_TRUCK` na escala interna `0..500`, até `OVER_REV_MAX_RPM = 580`), inércia configurável (`acc`/`dec`), *throttle fader*, crossfade `Idle ↔ Rev` (`revSwitchPoint`, `idleEndPoint`, `idleVolumeProportionPercentage`) e cálculo da razão de *pitch* DDS (`computePlaybackRate`).
- **Câmbio 6M com Overdrive (`AUTO`, `MANUAL`, `DIRECT`/Neutro):**
  - Relações padrão `[0, 3.8, 2.7, 1.95, 1.42, 1.0, 0.78]` (6ª Overdrive), ajustáveis individualmente na interface (`0.45×` a `6.0×` via `setGearRatio`).
  - Simula patinação de embreagem na arrancada em 1ª (`launchSlip`), tempo de troca, troca automática ascendente/descendente + *kickdown* em pé-embaixo e **redução múltipla** (ex.: `6ª → 3ª`) com sobregiro transitório (`overRevActive`) e reforço no ganho de `rev`.
- **Eventos Discretos e Freio-Motor:**
  - `start`, `airBrake` (automático pós-partida e manual), `parkingBrake` (automático pós-parada e manual), `shifting` e `horn` contínua com loop.
  - `wastegate` automático na soltura brusca do acelerador (`wastegateDropThreshold`, *cooldown*, ganho com *latch* e supressão durante reduções de marcha).
  - **Jake Brake:** acionamento manual ou automático (`jakeBrakeAuto`) quando `throttlePercent <= 5%`, `currentRpm >= jakeBrakeMinRpm` e `virtualSpeed > 25`, adicionando arrasto de desaceleração e silenciando o *Diesel Knock*.

#### 3. Motor DSP Amostra por Amostra (`src/dsp_engine.js`)
- **10 Canais de Áudio:**
  - Loops DDS com *pitch* variável e interpolação linear: `idle`, `rev`, `jakeBrake`.
  - Canais *one-shot* em taxa fixa com interpolação linear: `start`, `knock`, `wastegate`, `airBrake`, `parkingBrake`, `shifting`.
  - Loop sustentado em taxa fixa: `horn` (cicla `loopBegin..loopEnd` enquanto pressionada e executa a cauda de release até o fim ao soltar).
- **Diesel Knock Sincronizado:** Disparado em fase com o ciclo do `idle` (`knockInterval`), com acentuação adaptativa por arquitetura de cilindros (`V8`, `V8_468`, `R6`, `R6_2`, `V2`, `FLAT`).
- **Suavização Anti-Estalo:** Suavização exponencial por amostra (~`5 ms`, `smoothCoeff`) sobre `playbackRate`, ganhos dos canais, ganho mestre, *clip drive*, mistura do Jake Brake e coeficiente `alpha` do LPF.
- **Filtro Passa-Baixa Dinâmico (LPF IIR 2 Polos em Cascata):** Frequência de corte modulada exponencialmente entre `lpfMinCutoffHz` (padrão `900 Hz`) e `lpfMaxCutoffHz` (padrão `7500 Hz`) conforme `engineLoad`, RPM, sobregiro e Jake Brake (alternável entre `ON` e `BYPASS`).
- **Proteção de Pico (`HARD` vs. `SOFT` Clipping):**
  - `hardClipSample`: corte seco (`constrain`) em `[-1.0, 1.0]`.
  - `softClipSample`: aproximação racional de Padé contínua em C1 de `tanh(x)` (`x * (27 + x²) / (27 + 9x²)` para `|x| < 3`), portável para C++ no ESP32 sem uso de `exp()`.
- **Quantização de Saída (`8-bit` vs. `16-bit`):** Alterna entre simulação de **DAC interno de 8 bits do ESP32** (128 níveis) e **I2S de 16 bits MAX98357A** (32768 níveis), calculando o erro RMS de quantização (`quantErrorRms`).

#### 4. Bancada UI, Presets e Osciloscópio (`index.html`, `src/ui.js`)
- **Carregadores e 15 Presets Agrupados:** 10 *dropzones* (*drag-and-drop* ou seletor de arquivo) e 15 presets de um clique divididos em **Diesel Pesado** (`Fallback Sintético`, `Scania V8 (1000 HP)`, `CAT 3408 V8`, `Detroit 8V71 (Kenworth)`) e **Gasolina 4T** (`Chevy LS3 6.2 V8 (NASCAR)`, `Mustang 1965 V8`, `Chevy Nova V8`, `Chevy 468 Big Block V8`, `Rubicon HEMI 392 V8`, `Trackhawk V8`, `LaFerrari V12`, `Jaguar XJS V12`, `MGB GT V8`, `VW Fusca Boxer 4T`, `Land Cruiser FJ40 6L`), com sliders expandidos (`MAX_RPM_PERCENTAGE` até `450%`, `Knock Vol` até `800%`, `Knock Start Pt` até `450`). *(Obs.: os 14 presets reais buscam headers em `./referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/`, diretório ignorado pelo `.gitignore`; sem essa pasta local, a bancada opera integralmente com o pacote sintético de 10 canais ou com arquivos `.h` carregados pelo usuário.)*
- **Telemetria e Indicadores:** Exibe RPM interno/alvo/equivalente, multiplicador *Pitch DDS*, carga do motor, marcha e velocidade (`km/h`), corte do LPF, resolução DAC/I2S, pico pré/pós-clipping (`%`), contagem de amostras `> 1.0`, barra de *crossfade* `Idle ↔ Rev` e pílulas dos 10 canais ativos.
- **Osciloscópio e Curva de Transferência (`<canvas>`):** Traço sincronizado por cruzamento de zero ascendente (*rising zero-crossing*, 256 amostras visíveis, botão *Hold* e código de cores para normal / *hard clip* / *soft limit*) ao lado do gráfico em tempo real da curva `In × Out` (`HARD` vs. `SOFT`) com ponto de operação ao vivo.
- **Atalhos de Teclado:** `W`/`↑` (acelerar), `S`/`↓` (reduzir), `0` (marcha lenta), `E` (partida/desligar), `Espaço` (buzina), `F` (freio a ar), `G` (wastegate), `P` (freio de estacionamento), `J` (Jake Brake manual), `A`/`D` (reduzir/subir marcha), `1`–`6` (marcha direta), `N` (neutro / modo direto).

---

### Estrutura de Arquivos

```text
Sons_de_motores/
├── index.html                    # Interface da bancada (4 painéis + presets agrupados + canvas)
├── styles.css                    # Tema escuro de instrumentação e layout responsivo
├── package.json                  # Metadados (v1.5.0) e scripts npm (test, serve)
├── serve.py                      # Servidor HTTP local sem cache (AudioWorklet + ESM)
├── abrir_simulador.bat           # Inicializador Windows 1 clique (serve.py + abre aba)
├── diretrizes_simulador.md       # Diretrizes Clean-Room e arquitetura do simulador
├── PLANO_FASE4_ESP32_HARDWARE.md # Plano técnico Fase 4 (ESP32 + PAM8403 + L298N + 2S 18650)
├── .gitignore                    # Ignora clone local referencia/ e arquivos temporários
├── src/
│   ├── h_parser.js             # Parser de headers .h e geradores sintéticos (10 canais)
│   ├── physics.js              # Máquina de estados, curvas, câmbio 6M OD e eventos
│   ├── dsp_engine.js           # Motor DSP DDS, knock, LPF IIR, Padé clipper e DAC 8/16b
│   ├── dsp_processor.js        # Adaptador AudioWorkletProcessor e telemetria do osciloscópio
│   └── ui.js                   # Bindings da UI, presets, teclado e renderização do canvas
└── tests/
    ├── mvp.test.js             # Testes da Fase 1 (parser, reMap, inércia, DDS, estresse)
    ├── phase2.test.js          # Testes da Fase 2 (HORN_LOOP, estados, knock, clipping)
    ├── phase3.test.js          # Testes da Fase 3 (câmbio 6M OD, Jake Brake, LPF, 8/16-bit)
    └── e2e_ui_audio.test.js    # Harness E2E com DOM e AudioWorklet simulados
```

---

### Execução Local e Testes

#### Subir a Bancada
Navegadores exigem servidor HTTP (não `file://`) para liberar `AudioWorklet` e ES Modules.

No **Windows**, dê dois cliques em [`abrir_simulador.bat`](abrir_simulador.bat) (inicia `serve.py` na porta `8000` se necessário e abre `http://127.0.0.1:8000` em uma nova aba), ou rode manualmente:

```powershell
python serve.py 8000
# ou via npm:
npm run serve
```

Acesse `http://127.0.0.1:8000` no navegador. Para habilitar os 14 presets reais com `.h` localmente, clone uma vez o repositório de referência ignorado pelo Git:

```powershell
git clone --depth 1 https://github.com/TheDIYGuy999/Rc_Engine_Sound_ESP32.git referencia/Rc_Engine_Sound_ESP32
```

#### Executar os Testes
Requer **Node.js** (utiliza o runner nativo `node:test`, sem dependências externas no `npm`):

```powershell
node --test
# ou:
npm test
```

> **Sobre os testes com `.h` reais:** A suíte possui 28 testes em 4 arquivos. Todos os 20 testes unitários independentes (ondas sintéticas, física, câmbio 6M, DDS, LPF IIR, clipping, quantização 8/16 bits) executam sem arquivos externos. Os 8 testes de integração que leem headers `.h` reais dependem do repositório de referência ignorado no Git em `referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/`.

---

<a id="roadmap-pt"></a>

### Roadmap

- [x] **Fase 1 — MVP:** Parser `.h`, *fallback* sintético, DDS em taxa fixa com interpolação linear, mix `Idle` + `Rev`, física base e osciloscópio.
- [x] **Fase 2 — Eventos Discretos e Proteção de Pico:** Máquina de estados (`STARTING`/`STOPPING`/`PARKING_BRAKE`), `Diesel Knock` sincronizado ao ciclo com perfis de cilindro, `Wastegate`, `Air Brake`, `Horn` com loop contínuo e comparativo visual/matemático entre `hardClipSample` e `softClipSample` (Padé `tanh`).
- [x] **Fase 3 — Realismo Avançado:** Câmbio virtual de 6 marchas (relações configuráveis, 6ª Overdrive, *kickdown*, redução múltipla com sobregiro), `Jake Brake` (manual/automático), LPF IIR dinâmico de 2 polos e chave DAC 8 bits vs. I2S 16 bits.
- [ ] **Fase 4 — Porte Clean-Room para ESP32:** Tradução 1:1 de `physics` e `dsp_engine` para C++ embarcado no ESP32 com saída I2S/DMA (`MAX98357A`) ou DAC interno.

---

### Créditos e Finalidade

- **Créditos Originais:** Baseado na arquitetura, nos conceitos de síntese sonora e no formato dos arquivos de som do projeto *open-source* [**`Rc_Engine_Sound_ESP32`**](https://github.com/TheDIYGuy999/Rc_Engine_Sound_ESP32), criado por **TheDIYGuy999**. Todos os créditos pela concepção original e pelos pacotes de som pertencem ao autor original e a seus colaboradores.
- **Finalidade Didática:** Reimplementação em *Clean-Room* de caráter **100% educacional e experimental**, sem finalidade comercial ou lucrativa.
