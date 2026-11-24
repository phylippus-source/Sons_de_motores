# 🚛 DIRETRIZES DO PROJETO: Simulador Clean-Room de Som Diesel (PC → ESP32)

## 1. Visão e Objetivo

Construir uma bancada de simulação de som de motor a diesel no navegador (**HTML + JavaScript / AudioWorklet**) usando a abordagem de **Clean-Room Design**.

O objetivo **não** é apenas "fazer barulho no PC", mas **entender, visualizar e validar matematicamente** cada engrenagem de física e DSP (*Digital Signal Processing*) em um ambiente rápido e controlável, para depois reescrever a lógica **1:1 em C++ no ESP32**.

---

## 2. Escopo e Limites (O que entra e o que fica fora)

### ✅ Dentro do Escopo (Foco Total)

* **Leitura de Áudio:** Parser de arquivos `.h` originais do projeto (`signed char[]`, `sampleRate`, `sampleCount`).
* **Física do Veículo:** Acelerador, inércia (`acc`/`dec`), curvas não lineares (`reMap`), carga do motor, câmbio virtual e disparo de eventos sonoros.
* **Motor DSP (amostra por amostra):** Síntese DDS (acumulador de fase), interpolação linear, mixer multicanal, filtro dinâmico, *soft clipping* e simulação de quantização (DAC de 8 bits vs. I2S de 16 bits).
* **Instrumentação:** Painel de sliders, teclas de atalho, telemetria (RPM, marcha, sons ativos) e **osciloscópio em tempo real** para inspeção da onda.

### ❌ Fora do Escopo (Proibido misturar neste projeto)

* Controle de luzes, LEDs, NeoPixel, faróis ou piscas.
* Controle de ESC físico, pontes H, servos de direção ou *shaker motor*.
* Protocolos de rádio RC (SBUS, IBUS, PPM, PWM de receptor) ou Wi-Fi / ESP-NOW / EEPROM.
* Telas LCD externas (`TFT_eSPI`) ou leitura de tensão de bateria.

---

## 3. Regras de Ouro (Disciplina Clean-Room — Portabilidade para ESP32)

Para garantir que o código JS seja facilmente traduzido para C++ embarcado:

1. **Zero "Mágica" do Web Audio:** É proibido usar nós prontos de alto nível da API do navegador para processar o som (ex.: *não* usar `GainNode`, `BiquadFilterNode` ou `AudioBufferSourceNode` para variar o *pitch*). Toda a matemática de *pitch*, filtro, volume e mixagem deve ser escrita **manualmente, amostra por amostra**, dentro do loop do `AudioWorklet`.
2. **Processamento em Blocos (Espelho de DMA):** O áudio deve ser gerado preenchendo pequenos buffers (ex.: 128 ou 256 amostras por vez), exatamente como funciona o **I2S + DMA** no ESP32.
3. **Economia de Recursos:** Evitar alocação dinâmica de memória dentro do loop de áudio. Usar variáveis numéricas simples, arrays pré-alocados e operações que tenham equivalente direto em C++.
4. **Separação entre Física e Áudio:**
   * A **Física** roda em baixa frequência (~60 Hz / `setInterval` ou `requestAnimationFrame`), equivalente ao `loop()` do ESP32.
   * O **Áudio (DSP)** roda em alta frequência (taxa de amostragem fixa), equivalente à ISR / `AudioTask` do ESP32.

---

## 4. Arquitetura Modular (Os 4 Blocos)

1. **`h_parser.js` (Leitor de Headers):**
   * Carrega arquivos `.h` diretamente do computador (via seletor de arquivos / *drag-and-drop*).
   * Extrai o array `signed char` (`-128` a `127`), `sampleRate` e `sampleCount`.
   * **Fallback:** Gera uma onda sintética básica se nenhum `.h` tiver sido carregado ainda, permitindo testar a bancada imediatamente.
2. **`physics.js` (Física do Motor e Eventos):**
   * **Entradas:** Acelerador (`0..100%`), botões de partida/parada, buzina e freio.
   * **Lógica:** Aplica curva → calcula `targetRpm` → aplica inércia (`acc`/`dec`) → calcula troca de marcha → detecta quedas bruscas (*wastegate*, freio a ar e *jake brake*).
3. **`dsp_processor.js` (`AudioWorklet` — O Coração do Som):**
   * Roda em thread de áudio separada.
   * Recebe apenas o estado atual da física (`rpm`, `carga`, `triggers`) e escreve amostras no buffer de saída.
   * **Implementa:** Acumulador de fase (DDS) + interpolação linear + *knock sync* + mixer + filtro passa-baixa + *soft clipping* + chave 8/16 bits.
4. **`index.html` + `ui.js` (Bancada e Osciloscópio):**
   * Controles visuais, atalhos de teclado (`W`/`S` para acelerador, `Espaço` para buzina, etc.), telemetria e `<canvas>` desenhando a forma de onda e o indicador de *clipping*.

---

## 5. Roadmap Incremental (Sem pular etapas)

* **Fase 1 — MVP (Motor Base + Bancada):**
  * Interface HTML + servidor local simples.
  * Parser de `.h` funcionando.
  * DDS com interpolação linear rodando em taxa fixa (sem acelerar os outros sons!).
  * Sons de `Idle` e `Rev` misturados por RPM + osciloscópio na tela.
* **Fase 2 — Eventos Discretos e Proteção de Pico:**
  * Adicionar partida (`Start`), desligamento suave (`Stopping`), `Diesel Knock` sincronizado com o ciclo do `Idle`, `Wastegate` e freio a ar.
  * Implementar *soft clipping* e comparar visualmente no osciloscópio com o corte seco (`constrain`).
* **Fase 3 — Realismo Avançado:**
  * Câmbio automático/manual virtual de 6 marchas (5 marchas + 6ª Overdrive, relações configuráveis e redução múltipla) com som de troca.
  * `Jake Brake` (freio-motor).
  * Filtro passa-baixa dinâmico (muda o timbre conforme a carga do motor).
  * Chave seletora **8 bits (simula DAC interno) vs. 16 bits (simula I2S MAX98357A)**.
* **Fase 4 — Porte Clean-Room para ESP32:**
  * Traduzir os módulos validados (`physics` e `dsp_processor`) para C++ limpo no ESP32 (já preparado para I2S/DMA ou DAC).

---

## 6. Ambiente de Execução (PC)

* Arquivos salvos em uma pasta local (ex.: `esp32-sound-lab/`).
* Rodar via servidor HTTP local (ex.: `python -m http.server 8000` no terminal ou extensão *Live Server* do VS Code) — necessário para o navegador liberar o `AudioWorklet`.

---

## 7. Padrões de Engenharia (Clean Code e Clean Architecture)

Todo o código desenvolvido neste projeto (tanto o protótipo em JavaScript quanto o porte final em C++ para ESP32) deve seguir rigorosamente os princípios de **Robert C. Martin ("Uncle Bob")** em *Clean Code* e *Clean Architecture*:

* **Responsabilidade Única (SRP):** Cada módulo e função deve ter um único motivo para mudar (ex.: o parser só lê arquivos `.h`, a física só calcula o estado mecânico, o DSP só processa amostras de áudio e a UI só exibe/captura eventos).
* **Independência de Camadas (Clean Architecture):** As regras de negócio (Física e DSP) são o núcleo da aplicação e **não podem depender** de detalhes externos (DOM do navegador, sliders HTML, pinos físicos do ESP32 ou bibliotecas de hardware).
* **Código Legível e Autoexplicativo:** Usar nomes claros e sem abreviações obscuras, escrever funções curtas e coesas e evitar números mágicos e efeitos colaterais ocultos.

---

## 8. Créditos e Finalidade (Sem Fins Lucrativos)

* **Créditos Originais:** Este projeto de estudo é baseado na arquitetura, nos conceitos de síntese sonora e nos arquivos de áudio do projeto *open-source* **`Rc_Engine_Sound_ESP32`**, criado por **TheDIYGuy999** no GitHub (<https://github.com/TheDIYGuy999/Rc_Engine_Sound_ESP32>). Todos os créditos pela concepção original e pelos pacotes de som pertencem ao autor original e a seus colaboradores.
* **Finalidade Estritamente Didática:** Esta reimplementação em *clean-room* tem caráter **100% educacional e experimental**, sendo voltada exclusivamente para o aprendizado de DSP, física de motores e programação embarcada, **sem qualquer finalidade comercial ou lucrativa**.
