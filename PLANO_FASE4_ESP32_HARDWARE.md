# Plano Técnico — Fase 4: Firmware ESP32 (Áudio DSP + Motor DC TT 6V + L298N + Controle Remoto)

Documento de engenharia para levar a bancada Clean-Room de [Sons_de_motores](./diretrizes_simulador.md) ao hardware físico em **Arduino IDE**, integrando síntese de áudio em tempo real (`PAM8403`), simulação física de inércia/marchas no motor elétrico (`L298N` + motor TT 6V amarelo), telemetria/comando sem fio (`ESP-NOW` ou `Bluetooth`) e perfis de áudio **4T a gasolina / carro de passeio / estilo NASCAR**.

---

## 1. Definições Travadas de Hardware e Software

| Item | Definição | Observação de Engenharia |
| :--- | :--- | :--- |
| **MCU** | `ESP32` (DevKit 30 ou 38 pinos) | Dual-Core: **Core 1** dedicado ao DSP + DAC DMA; **Core 0** dedicado à física + PWM do motor + rádio |
| **Amplificador de Áudio** | `PAM8403` (Classe D estéreo/mono, `5 V`) | Alimentado pelo DAC interno do ESP32 (`GPIO25`), com filtro RC anti-aliasing + acoplamento DC |
| **Driver de Motor** | Ponte H `L298N` | Controle via `ENA` (LEDC PWM `16–20 kHz`) + `IN1`/`IN2` (frente, *coast* e freio ativo) |
| **Atuador** | Motor DC `6 V` amarelo com caixa de redução (TT) | Compensação de zona morta (*stiction*) ~`28–35%` + pulso curto de arranque (*kickstart*) |
| **Alimentação** | 2 baterias `18650` genéricas em série (**2S**) | Faixa real: `6,0 V` (descarregada) a `8,4 V` (carga cheia); nominal `7,4 V` |
| **Controle Remoto** | `ESP-NOW` (baixa latência) ou `Bluetooth` (celular) | Failsafe obrigatório de `500 ms` (corta acelerador e coloca ponte H em roda livre) |
| **IDE / Toolchain** | `Arduino IDE` (`esp32` Arduino Core) | Estrutura plana em `firmware_esp32/SonsDeMotores_ESP32/` (`.ino` + `.h`/`.cpp`) |

---

## 2. Projeto Elétrico, Potência e Proteções

### 2.1 Casamento de Tensão `2S 18650` + `L298N` + Motor `6 V`
- A ponte H `L298N` usa estágio de potência BJT Darlington com queda de tensão típica de **`~1,8 V a 2,4 V`** sob carga.
- Com `2S 18650`:
  - Carga cheia (`8,4 V`): motor enxerga até `~6,2–6,6 V` em 100% de duty cycle.
  - Tensão nominal (`7,4 V`): motor enxerga `~5,2–5,6 V`.
- **Recomendação no firmware:** travar o teto de PWM em **`85–90%` (`PWM_MAX`)** para proteger as bobinas/escovas do motor TT e deixar margem térmica nas células 18650 genéricas.

### 2.2 Isolação de Alimentação (Prevenção de *Brownout Reset* no ESP32)
**Não alimente o ESP32 nem o PAM8403 pelo regulador `78M05` da placa L298N.** Em baterias 18650 genéricas (alta resistência interna), o pico de partida do motor TT afunda o barramento `2S` e derruba o `78M05`, causando *Brownout Reset* contínuo no ESP32 e estalos graves no `PAM8403`.

#### Topologia recomendada (varejo BR, custo baixo):
1. **BMS 2S 10A ou 20A** (~R\$ 8–15): proteção mínima obrigatória nas duas `18650` genéricas contra sub-tensão (`< 3,0 V/célula`), curto-circuito e sobrecarga.
2. **Módulo Buck Step-Down dedicado (`MP1584EN` ou `LM2596` ajustado em `5,00 V`)** (~R\$ 8–15): ligado à saída da `BMS 2S` para alimentar exclusivamente **ESP32 (`VIN/5V`) + `PAM8403` (`5V`)**.
3. **Diodo Schottky em série + Capacitor na entrada do Buck (opcional anti-afundamento):** diodo `SS34`/`1N5822` (~R\$ 1–2) antes de um capacitor de `470 µF / 16 V` evita que a descarga de retorno para o motor drene a reserva dos `5 V` durante transientes de arranque.
4. **Desacoplamento de barramento:**
   - **`1000 µF / 16 V`** eletrolítico (~R\$ 2–4) nos bornes `VMS` e `GND` da `L298N`.
   - **`470 µF / 10 V`** + **`100 nF` cerâmico** próximos ao `VCC`/`GND` do `PAM8403`.
5. **Aterramento em estrela (*Star Ground*):** ligar os negativos em um único ponto junto à `BMS 2S` — um ramal grosso para o `GND` do `L298N` e outro ramal dedicado para `Buck -> ESP32 -> PAM8403`, evitando retorno de corrente de motor pelo terra de áudio.

### 2.3 Condicionamento de Sinal DAC (`GPIO25` → `PAM8403`)
O `DAC1` do ESP32 entrega de `0 V` a `3,3 V` centrados em `1,65 V` (componente DC) com degraus de atualização em `22050 Hz`. Ligar direto na entrada do `PAM8403` causa saturação e ruído agudo:
- **Filtro passa-baixas RC simples:** resistor `1 kΩ` em série + capacitor `10 nF` para o terra (`f_c ≈ 15,9 kHz`).
- **Desacoplamento AC:** capacitor de **`1 µF` a `10 µF`** (filme ou eletrolítico com `+` voltado para o ESP32) em série até a entrada `L` ou `R` do `PAM8403`.
- **Atenuador de entrada:** potenciômetro/trimpot `10 kΩ` (~R\$ 2–5) ou divisor resistivo `10 kΩ / 4,7 kΩ` após o capacitor para não clipar o estágio de entrada do `PAM8403` (que satura facilmente com sinal perto de `3,3 Vpp`).
- **Nota de projeto:** nunca deixar os pinos `IN1`/`IN2`/`ENA` ou jumpers da `L298N` passando em paralelo ao fio de sinal do `PAM8403` (usar fiação curta ou par trançado com `GND`).

---

## 3. Pinagem Recomendada (`ESP32 DevKit`)

Escolha de pinos livres de *strapping pins* (`GPIO0`, `GPIO2`, `GPIO12`, `GPIO15`) e fora do `ADC2` (que fica bloqueado quando Wi-Fi / `ESP-NOW` estão ativos):

| Pino ESP32 | Função | Destino no Hardware | Observações |
| :--- | :--- | :--- | :--- |
| **`GPIO25`** | `DAC1` (DMA 8-bit, `22050 Hz`) | `PAM8403` (Entrada `IN_L`/`R` via filtro RC + cap AC) | Saída analógica dedicada do Core 1 |
| **`GPIO27`** | `LEDC PWM` (`16–20 kHz`, 10-bit) | `L298N ENA` (remover jumper `5V_ENA` se presente) | Frequência ultrassônica reduz ruído audível no motor misturando no som |
| **`GPIO32`** | Saída digital | `L298N IN1` | Controle de sentido / *coast* / freio |
| **`GPIO33`** | Saída digital | `L298N IN2` | Controle de sentido / *coast* / freio |
| **`GPIO34`** | `ADC1_CH6` (somente entrada) | Divisor de tensão da bateria `2S` (opcional) | Ex.: `22 kΩ` (ao `2S+`) + `10 kΩ` (ao `GND`) + `100 nF` para leitura segura `< 2,7 V` |
| **`GPIO26`** | Livre (`DAC2` ou digital auxiliar) | Opcional: canal 2 / indicador / LED | Útil se futuramente separar som do escapamento e acessórios |

> **Atenção:** remover o jumper do `ENA` no módulo `L298N` antes de conectar o `GPIO27`. Nunca usar `GPIO12` em driver de motor (se puxado em nível alto no boot, muda a tensão de flash de `3,3 V` para `1,8 V` e trava a gravação).

---

## 4. Arquitetura Dual-Core (`Arduino IDE`) e Simulação de Inércia + Marchas

### 4.1 Divisão de Tarefas FreeRTOS
- **Core 1 (`TaskAudioDSP`, prioridade `configMAX_PRIORITIES - 2`):**
  - Port 1:1 de `src/dsp_engine.js` usando ponteiros de 8 bits diretamente em `PROGMEM` (Flash), evitando cópias em RAM.
  - Preenche buffers `256` amostras a `22050 Hz` (~`11,6 ms` por bloco) usando `i2s_write()` em modo `I2S_MODE_DAC_BUILT_IN` (`GPIO25`, sem chamadas bloqueantes nem `Serial.print`).
- **Core 0 (`TaskPhysicsMotor`, período fixo `2 ms` / `500 Hz` via `vTaskDelayUntil`):**
  - Port 1:1 de `EnginePhysics` ([src/physics.js](./src/physics.js)) em ponto fixo / `float`, mantendo exatamente:
    - Faixa nominal `0..500`, `OVER_REV_MAX_RPM = 580`, `MAX_GEAR = 6` (`[0, 3.8, 2.7, 1.95, 1.42, 1.0, 0.78]`).
    - Janela de troca `SHIFTING` (`0,32 s`) + cooldown (`0,45 s`).
  - Atualiza `throttle`, `gear`, `currentRpm`, `virtualSpeed` e estado do motor (`OFF`, `STARTING`, `RUNNING`, `STOPPING`, `PARKING_BRAKE`) e escreve o estado atômico compartilhado para o Core 1.

### 4.2 Comportamento Físico do Motor TT `6 V` na `L298N`
Para o eixo amarelo reproduzir fielmente o comportamento de um veículo pesado (ou de passeio/pista):

1. **Modos de Ponte H sincronizados com `EnginePhysics`:**
   - **Tração normal (`RUNNING` e engatado):** `IN1 = HIGH`, `IN2 = LOW`, `ENA = pwmMapped`.
   - **Troca de marcha (`isShifting == true`, `320 ms`) ou Neutro (`gear == 0`):** **Roda livre (*Coast*)** (`IN1 = LOW`, `IN2 = LOW`, `ENA = 0`). O motor perde alimentação exatamente durante a abertura da embreagem e mantém embalo físico enquanto a rotação do som cai e a marcha seguinte engata.
   - **Freio / *Jake Brake* (`brakeActive` ou desaceleração com freio motor):** **Frenagem dinâmica ativa** (`IN1 = HIGH`, `IN2 = HIGH`, `ENA = brakePwm` proporcional à intensidade de frenagem).
   - **Partida (`STARTING`) / Desligado (`OFF`):** `ENA = 0`, motor travado/parado (`IN1 = LOW`, `IN2 = LOW`).

2. **Compensação de Zona Morta (*Stiction*) do Motor TT:**
   - Motores TT amarelos têm alto atrito estático na caixa de engrenagens plásticas: costumam não girar abaixo de `~28–35%` de duty cycle (`~290–360` em escala `0..1023`).
   - Mapeamento recomendado quando `virtualSpeed > 0`:
     - Se saindo da inércia (`speed == 0 → > 0`): aplicar pulso de **kickstart** (`~55%` PWM por `40–60 ms`) para vencer o atrito estático.
     - Em movimento: mapear `virtualSpeed` (`0..MAX_VIRTUAL_SPEED`) para `[PWM_MIN_MOVEMENT .. PWM_MAX]` (ex.: `[320 .. 900]` em 10-bit `0..1023`).
   - Como `EnginePhysics` já integra aceleração pela relação da marcha (`1ª = 3.8` até `6ª = 0.78`), a inércia de saída pesada na `1ª` e o ganho gradual até a `6ª OD` acontecem naturalmente no eixo do motor!

### 4.3 Estrutura do Sketch na Arduino IDE
```text
d:\phylippus\Dev\Sons_de_motores\
└── firmware_esp32\
    └── SonsDeMotores_ESP32\
        ├── SonsDeMotores_ESP32.ino   (setup, Core 0 loop física/L298N/rádio + DAC DMA)
        ├── engine_physics.h / .cpp   (port 1:1 de src/physics.js)
        ├── dsp_engine.h / .cpp       (port 1:1 de src/dsp_engine.js em PROGMEM)
        ├── motor_l298n.h / .cpp      (LEDC PWM, stiction, kickstart, coast/brake)
        ├── remote_control.h / .cpp   (ESP-NOW ou Bluetooth/BLE + failsafe 500 ms)
        └── sound_packs.h             (seleção dos arrays .h do veículo ativo)
```
*(No Arduino IDE, selecionar a placa **ESP32 Dev Module** e usar o esquema de partição **Huge APP (3MB No OTA / 1MB SPIFFS)** caso utilize `Bluetooth` + bancos `.h` maiores na Flash.)*

---

## 5. Controle Remoto (`ESP-NOW` vs `Bluetooth` de Celular)

| Critério | `ESP-NOW` | `Bluetooth Classic (SPP)` / `BLE (NimBLE)` |
| :--- | :--- | :--- |
| **Hardware necessário** | Precisa de **2º ESP32** como transmissor (joystick/botões/potenciômetro) | Usa direto o **celular Android/iOS** sem hardware extra |
| **Latência e jitter** | Ultrabaixa (`~1–3 ms`), excelente para resposta de acelerador | Boa (`15–40 ms`), totalmente suficiente para simulação de inércia |
| **Impacto em RAM/Flash no ESP32** | Muito leve (não carrega pilha Bluetooth) | `BluetoothSerial` (Classic) consome bastante RAM/Flash (exige *Huge APP*); **`NimBLE-Arduino`** é bem mais enxuto e funciona em iOS e Android |
| **Estabilidade com DAC/DMA** | Excelente usando `Core 0` isolado | Boa usando `NimBLE` no `Core 0`; atenção se ativar áudio + BT Classic simultâneos na RAM |

### Protocolo Unificado Sugerido (compatível com ambos)
Pacote compacto (`struct` binária no `ESP-NOW` ou texto curto por linha via serial BT/BLE):
- `throttle` (`0..100`) — pedal do acelerador
- `brake` (`0..100`) — freio de serviço / estacionamento
- `gearCmd` — modo (`AUTO` / `MANUAL` / `NEUTRO`), `UP` (`+`), `DOWN` (`-`)
- `flags` — `ignitionToggle` (liga/desliga motor), `horn` (buzina), `jakeBrake` (freio motor), `profileNext` (opcional: alternar som)
- **Failsafe obrigatório:** se nenhum pacote válido chegar por **`> 500 ms`**, zerar `throttle = 0`, acionar estado seguro e colocar `L298N` em *coast* (`ENA = 0`).

---

## 6. Catálogo de Motores 4T a Gasolina (Passeio, Muscle e Estilo NASCAR) já no Projeto

Todos os veículos abaixo já existem localmente em `referencia/Rc_Engine_Sound_ESP32/src/vehicles/` e seus bancos `.h` ficam em `referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/` — portanto podem ser carregados **agora mesmo** na bancada Web ([index.html](./index.html)) via arrastar/soltar ou botão `.h`, e depois compilados direto no ESP32.

### 6.1 Estilo NASCAR / Muscle V8 Americano 4T
Perfis V8 aspirados/pista com giro limpo e timbre característico de stock car / muscle:

| Veículo (`src/vehicles/`) | Timbre / Perfil | `start` | `idle` | `rev` | `knock` (opcional/baixo) | `acc` / `dec` ref. |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`Defender62LS3.h`** | **Chevy LS3 6.2L V8** *(melhor ponto de partida estilo NASCAR / stock car moderno)* | `62LS3Start2.h` | `62LS3Idle.h` | `62LS3Rev2.h` | `62LS3Knock.h` | `acc=3`, `dec=1` |
| **`1965FordMustangV8.h`** | **Ford Mustang 1965 V8** *(V8 clássico grave estilo stock antigo)* | `1965FordMustangV8startShort.h` | `1965FordMustangV8idleLowpass.h` | `1965FordMustangV8revLowpass.h` | `1965FordMustangV8knockLowpass.h` | `acc=2`, `dec=1` |
| **`ChevyNovaCoupeV8.h`** | **Chevy Nova Coupe V8** | `DefenderV8Start.h` | `ChevyNovaCoupeV8idle.h` | `ChevyNovaCoupeV8rev.h` | `ChevyNovaCoupeV8knock.h` | `acc=2`, `dec=1` |
| **`Chevy468.h`** | **Chevy Big Block / Pickup V8** | `ChevyPickupV8SoundStart.h` | `ChevyPickupV8SoundIdle.h` | `ChevyPickupV8SoundRev.h` | `ChevyPickupV8SoundKnock.h` | `acc=2`, `dec=1` |
| **`JeepWranglerRubicon392V8.h`** | **HEMI 392 V8 moderno** | `JeepWranglerRubicon392V8Start.h` | `JeepWranglerRubicon392V8Idle.h` | `JeepWranglerRubicon392V8Rev.h` | `JeepWranglerRubicon392V8Knock.h` | `acc=3`, `dec=1` |
| **`JeepGrandCherokeeTrackhawk.h`** | **Trackhawk V8** *(usa `ScaniaV8rev.h` no rev na ref.)* | `carCranking.h` | `JeepGrandCherokeeTrackhawkIdle.h` | `ScaniaV8rev.h` | `TrackhawkKnock.h` | `acc=2`, `dec=1` |

*(Também há o perfil `DefenderV8OpenPipe.h` na pasta `src/vehicles/` como opção V8 de escape direto caso queira avaliar os `.h` internos depois.)*

### 6.2 Esportivos / Supercarros (Giro Alto)
| Veículo (`src/vehicles/`) | Timbre / Perfil | `start` | `idle` | `rev` | `knock` | `acc` / `dec` ref. |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`LaFerrari.h`** | **V12 italiano de alto giro** | `LaFerrariStart.h` | `LaFerrariIdle.h` | `LaFerrariRev.h` | `LaFerrariKnock.h` | `acc=2`, `dec=1` |
| **`JaguarXJS.h`** | **V12 britânico suave** | `JaguarXJSstart.h` | `JaguarXJSidle2.h` | `JaguarXJSrev2.h` | *(sem knock)* | `acc=2`, `dec=1` |
| **`MGBGtV8.h`** | **Roadster inglês V8 clássico** | `MGBGtV8start.h` | `MGBGtV8idle.h` | `MGBGtV8rev.h` | `MGBGtV8knock.h` | `acc=2`, `dec=1` |

### 6.3 Carro de Passeio / 4T Clássico (4 e 6 Cilindros)
| Veículo (`src/vehicles/`) | Timbre / Perfil | `start` | `idle` | `rev` | `knock` | `acc` / `dec` ref. |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`VwBeetle.h`** | **Fusca (Boxer 4 cilindros 4T refrigerado a ar)** | `VWBeetleStart.h` | `VWBeetleIdle.h` | `VWBeetleRev2.h` | `VWBeetleKnock.h` | `acc=3`, `dec=1` |
| **`LandcruiserFJ40.h`** | **Toyota FJ40 (6 cilindros em linha 4T a gasolina)** | `DefenderV8Start.h` | `FJ40idle.h` | `FJ40rev2.h` | `FJ40knock.h` | `acc=2`, `dec=1` |
| **`HarleyDavidsonFXSB.h`** | **V-Twin 4T** *(referência de moto 4T)* | `HarleyDavidsonFXSBStart.h` | `HarleyDavidsonFXSBIdle.h` | `HarleyDavidsonFXSBrev.h` | `HarleyDavidsonFXSBKnock.h` | `acc=4`, `dec=2` |

### 6.4 Como Ajustar a Física para Som de Carro de Passeio / NASCAR (4T Gasolina)
Ao testar qualquer perfil acima no simulador Web ou no ESP32, a diferença entre "caminhão diesel pesado" e "carro 4T gasolina / stock car" está em 4 parâmetros de [src/physics.js](./src/physics.js):
1. **Desligar ou zerar `dieselKnock` / `jakeBrake` / `airBrake`:** em carro a gasolina, `dieselKnockVolumePercentage = 0` (ou bem baixo só como estalo de escapamento nos perfis que usam `*knockLowpass.h`) e `wastegate` apenas se quiser simular turbo.
2. **Aumentar resposta do acelerador:** subir `acc` para **`4..7`** e `dec` para **`2..4`** (em vez de `acc=2, dec=1` do caminhão carregado).
3. **Alargar o teto de rotação (*pitch*):** subir `maxRpmPercentage` de `290%` (diesel) para **`360–460%`** (NASCAR / esportivo gira bem mais agudo no corte de marcha).
4. **Relações e troca de marcha mais rápidas:** reduzir `shiftDurationSeconds` (`0.32 s` → `0.15–0.22 s`) e aproximar relações de marcha (`4` ou `5` marchas mais curtas para carro de passeio/pista).

---

## 7. Roadmap de Execução por Marcos Curtos (Validação por Etapa)

- **Marco 4.1 — Bancada Elétrica + Teste Isolado do Motor TT (`L298N`):**
  Sketch mínimo no Arduino IDE validando pinos `GPIO27/32/33`, leitura `2S`, compensação de zona morta (*stiction*) e transição **Tração → Coast → Freio ativo** sem *brownout*.
- **Marco 4.2 — Port da Física (`EnginePhysics`) acoplada ao Motor TT:**
  Rodar `EnginePhysics` a `500 Hz` no Core 0 e sentir na mão/roda do motor TT as 6 marchas, embalo no *coast* de troca e inércia de caminhão (ou modo carro 4T rápido).
- **Marco 4.3 — Áudio DSP no Core 1 (`GPIO25` → `PAM8403`):**
  Port de `dsp_engine.js` com `22050 Hz` DMA no DAC interno + seleção entre preset **Diesel Caminhão** e **V8 Gasolina (`62LS3` / `Mustang 65`)** sem ruído de PWM no alto-falante.
- **Marco 4.4 — Controle Remoto (`ESP-NOW` ou `Bluetooth/BLE`):**
  Integração do receptor no Core 0 com painel simples (celular ou 2º ESP32) e failsafe de `500 ms`.
- **Marco 4.5 — Calibração Fina na Bancada:**
  Ajuste do piso de PWM do motor TT, nível do `PAM8403` e perfis salvos (Modo Caminhão Pesado vs Modo Carro 4T / NASCAR).
