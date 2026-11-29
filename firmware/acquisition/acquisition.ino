// HydroSense - nodo de adquisición (ESP32 DevKit 30 pines)
// Requiere: Arduino-ESP32 core 3.1 o superior (IDF 5.x), librerías PubSubClient, OneWire y DallasTemperature.
// El procesamiento de señal (dsp.h) está probado en PC.
#include <WiFi.h>
#include <PubSubClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <sys/time.h>
#include "esp_idf_version.h"
#include "esp_adc/adc_continuous.h"
#include "esp_adc/adc_cali.h"
#include "esp_adc/adc_cali_scheme.h"
#include "config.h"
#include "dsp.h"
using namespace hs;

#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 2, 0)
  #define ATTEN_11DB ADC_ATTEN_DB_12
#else
  #define ATTEN_11DB ADC_ATTEN_DB_11
#endif

static const adc_channel_t CH_A = ADC_CHANNEL_6, CH_B = ADC_CHANNEL_7, CH_P = ADC_CHANNEL_4;

// ---------- estructuras ----------
struct Frame { int16_t a[N]; int16_t b[N]; };
struct Pkt   { uint8_t len; uint8_t d[18 + 2 * NBINS]; };
struct Sum   { uint64_t ts; SecOut a, b; };
struct RecFrame { uint16_t seq; Frame f; };

static QueueHandle_t frameQ, pktQ, sumQ, recQ;
static adc_continuous_handle_t adcH;
static adc_cali_handle_t cali = nullptr;
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static volatile uint32_t pSum = 0, pCnt = 0;
static volatile uint32_t adcErr = 0, dropFrames = 0, recDrops = 0;
static volatile bool recOn = false;
static volatile uint16_t recSeq = 0;
static Dsp dsp;

static WiFiClient wifi;
static PubSubClient mqtt(wifi);
static OneWire ow(PIN_ONEWIRE);
static DallasTemperature ds(&ow);
static float lastTemp = -127.f; static int lastTempQ = Q_SIN_SENAL;
static uint32_t tSec = 0, tTemp = 0, tDiag = 0, tNet = 0, tMqtt = 0; static bool tempPend = false;
static const char* T_ESP  = "hydrosense/" NODO "/espectro";
static const char* T_VIB  = "hydrosense/" NODO "/vibracion";
static const char* T_PROC = "hydrosense/" NODO "/proceso";
static const char* T_EST  = "hydrosense/" NODO "/estado";
static const char* T_DIAG = "hydrosense/" NODO "/diag";
static const char* T_TIME = "hydrosense/tiempo";

static uint64_t nowMs() { struct timeval tv; gettimeofday(&tv, nullptr); return (uint64_t)tv.tv_sec * 1000ULL + tv.tv_usec / 1000; }
static bool timeOk() { return nowMs() > 1577836800000ULL; }   // posterior a 2020-01-01 => reloj sincronizado

static void mqttCb(char* topic, byte* payload, unsigned int len) {
  if (strcmp(topic, T_TIME) != 0 || len == 0 || len >= 24) return;
  char buf[24]; memcpy(buf, payload, len); buf[len] = '\0';
  uint64_t ms = strtoull(buf, nullptr, 10);
  if (ms <= 1577836800000ULL) return;
  struct timeval tv; tv.tv_sec = (time_t)(ms / 1000ULL); tv.tv_usec = (suseconds_t)((ms % 1000ULL) * 1000ULL);
  settimeofday(&tv, nullptr);
}

// ---------- diagnóstico WiFi ----------
static void hsWifiEvt(WiFiEvent_t ev, WiFiEventInfo_t info) {
  if (recOn) return;   // no ensuciar el flujo binario de grabación
  if (ev == ARDUINO_EVENT_WIFI_STA_DISCONNECTED)
    Serial.printf("HSWIFI desconectado razon=%d\n", info.wifi_sta_disconnected.reason);
  else if (ev == ARDUINO_EVENT_WIFI_STA_GOT_IP)
    Serial.printf("HSWIFI conectado ip=%s rssi=%d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
}

static void wifiScan() {
  int n = WiFi.scanNetworks();
  Serial.printf("HSWIFI redes visibles: %d (buscando '%s')\n", n, WIFI_SSID);
  for (int i = 0; i < n; i++)
    Serial.printf("HSWIFI   '%s' canal=%d rssi=%d%s\n", WiFi.SSID(i).c_str(), WiFi.channel(i), WiFi.RSSI(i), WiFi.SSID(i) == WIFI_SSID ? "  <-- ESTA" : "");
  WiFi.scanDelete();
}

// ---------- ADC continuo ----------
static void adcInit() {
  adc_continuous_handle_cfg_t hc = {}; hc.max_store_buf_size = 8192; hc.conv_frame_size = 1024;
  ESP_ERROR_CHECK(adc_continuous_new_handle(&hc, &adcH));
  adc_digi_pattern_config_t pat[3] = {};
  const adc_channel_t chs[3] = {CH_A, CH_B, CH_P};
  for (int i = 0; i < 3; i++) { pat[i].atten = ATTEN_11DB; pat[i].channel = chs[i]; pat[i].unit = ADC_UNIT_1; pat[i].bit_width = ADC_BITWIDTH_12; }
  adc_continuous_config_t cfg = {}; cfg.pattern_num = 3; cfg.adc_pattern = pat;
  cfg.sample_freq_hz = (uint32_t)(FS * 3); cfg.conv_mode = ADC_CONV_SINGLE_UNIT_1; cfg.format = ADC_DIGI_OUTPUT_FORMAT_TYPE1;
  ESP_ERROR_CHECK(adc_continuous_config(adcH, &cfg));
  adc_cali_line_fitting_config_t cc = {}; cc.unit_id = ADC_UNIT_1; cc.atten = ATTEN_11DB; cc.bitwidth = ADC_BITWIDTH_12;
  if (adc_cali_create_scheme_line_fitting(&cc, &cali) != ESP_OK) cali = nullptr;
  ESP_ERROR_CHECK(adc_continuous_start(adcH));
}

static float rawToMv(float raw) {
  if (cali) { int mv = 0; if (adc_cali_raw_to_voltage(cali, (int)lrintf(raw), &mv) == ESP_OK) return (float)mv; }
  return raw * 3100.f / 4095.f;   // aproximación sin calibración de fábrica
}

static void adcTask(void*) {
  static uint8_t raw[1024]; static Frame f; static RecFrame rf;
  int ia = 0, ib = 0;
  for (;;) {
    uint32_t got = 0;
    esp_err_t r = adc_continuous_read(adcH, raw, sizeof(raw), &got, 100);
    if (r == ESP_ERR_TIMEOUT) continue;
    if (r != ESP_OK) { adcErr++; continue; }
    for (uint32_t i = 0; i + SOC_ADC_DIGI_RESULT_BYTES <= got; i += SOC_ADC_DIGI_RESULT_BYTES) {
      adc_digi_output_data_t* p = (adc_digi_output_data_t*)&raw[i];
      uint32_t ch = p->type1.channel, d = p->type1.data;
      if (ch == CH_A) { if (ia < N) f.a[ia++] = (int16_t)d; }
      else if (ch == CH_B) { if (ib < N) f.b[ib++] = (int16_t)d; }
      else if (ch == CH_P) { portENTER_CRITICAL(&mux); pSum += d; pCnt++; portEXIT_CRITICAL(&mux); }
      if (ia == N && ib == N) {
        if (xQueueSend(frameQ, &f, 0) != pdTRUE) dropFrames++;
        if (recOn) { rf.seq = recSeq++; memcpy(&rf.f, &f, sizeof(Frame)); if (xQueueSend(recQ, &rf, 0) != pdTRUE) recDrops++; }
        ia = ib = 0;
      }
    }
  }
}

// ---------- DSP: espectro (31 fps) y resúmenes de ~1 s ----------
static void putU32(uint8_t* p, uint32_t v) { for (int i = 0; i < 4; i++) p[i] = (v >> (8 * i)) & 0xFF; }
static void putU64(uint8_t* p, uint64_t v) { for (int i = 0; i < 8; i++) p[i] = (v >> (8 * i)) & 0xFF; }

static void dspTask(void*) {
  static Frame f; static FrameOut oa, ob; static SecAccum aa, ab; static Pkt pk; uint32_t seq = 0;
  for (;;) {
    if (xQueueReceive(frameQ, &f, portMAX_DELAY) != pdTRUE) continue;
    dsp.frame(f.a, oa); dsp.frame(f.b, ob);
    uint64_t ts = nowMs();
    pk.d[0] = 'H'; pk.d[1] = 'S'; pk.d[2] = 1; pk.d[3] = 2;
    putU32(&pk.d[4], seq++); putU64(&pk.d[8], ts); pk.d[16] = BIN_FIRST; pk.d[17] = NBINS;
    memcpy(&pk.d[18], oa.q, NBINS); memcpy(&pk.d[18 + NBINS], ob.q, NBINS); pk.len = 18 + 2 * NBINS;
    xQueueSend(pktQ, &pk, 0);
    aa.add(oa); ab.add(ob);
    if (aa.frames >= SEC_FRAMES) { Sum s; s.ts = ts; s.a = finalize(aa); s.b = finalize(ab); xQueueSend(sumQ, &s, 0); aa.reset(); ab.reset(); }
  }
}

// ---------- red ----------
static void netTick() {
  if (WiFi.status() != WL_CONNECTED) {
    // Reintento espaciado: dar tiempo a que termine el intento anterior en vez de llamar reconnect() cada 5 s
    if (millis() - tNet > 15000) { tNet = millis(); WiFi.disconnect(false); WiFi.begin(WIFI_SSID, WIFI_PASS); }
    return;
  }
  if (!mqtt.connected() && millis() - tMqtt > 2000) {
    tMqtt = millis();
    String id = String("hs-") + NODO + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    if (mqtt.connect(id.c_str(), nullptr, nullptr, T_EST, 1, true, "offline")) {
      mqtt.publish(T_EST, "online", true);
      mqtt.subscribe(T_TIME);
    }
    else if (!recOn) Serial.printf("HSMQTT fallo state=%d broker=%s:%d ip_esp32=%s\n", mqtt.state(), MQTT_HOST, MQTT_PORT, WiFi.localIP().toString().c_str());
  }
  mqtt.loop();
}

static void numOrNull(char* out, size_t n, float v, bool ok) { if (ok) snprintf(out, n, "%.3f", v); else snprintf(out, n, "null"); }

static void publishVib(const char* pinza, uint64_t ts, const SecOut& s) {
  char b[200];   // aunque la calidad no sea ok se mandan los números medidos; el backend decide con q
  snprintf(b, sizeof(b), "{\"ts\":%llu,\"pinza\":\"%s\",\"rms\":%.3f,\"b1\":%.3f,\"b2\":%.3f,\"b3\":%.3f,\"n\":%u,\"q\":\"%s\"}",
           (unsigned long long)ts, pinza, s.rms, s.b1, s.b2, s.b3, (unsigned)s.n, qstr(s.q));
  mqtt.publish(T_VIB, b);
}

static void secondTick() {
  if (millis() - tSec < 1000) return; tSec += 1000; if (millis() - tSec > 2000) tSec = millis();
  if (!timeOk() || !mqtt.connected()) { portENTER_CRITICAL(&mux); pSum = 0; pCnt = 0; portEXIT_CRITICAL(&mux); return; }
  uint32_t s, c; portENTER_CRITICAL(&mux); s = pSum; c = pCnt; pSum = 0; pCnt = 0; portEXIT_CRITICAL(&mux);
  Press p{0, Q_SIN_SENAL}; if (c > 0) p = pressure_from_mv(rawToMv((float)s / c), SHUNT_OHMS, PRESION_FONDO_KPA);
  char pv[16], tv[16], b[220]; numOrNull(pv, sizeof pv, p.kpa, p.q == Q_OK); numOrNull(tv, sizeof tv, lastTemp, lastTempQ == Q_OK);
  snprintf(b, sizeof b, "{\"ts\":%llu,\"presion_kpa\":%s,\"temp_c\":%s,\"q_presion\":\"%s\",\"q_temp\":\"%s\"}",
           (unsigned long long)nowMs(), pv, tv, qstr(p.q), qstr(lastTempQ));
  mqtt.publish(T_PROC, b);
}

static void tempTick() {   // conversión asíncrona: pedir y leer 800 ms después
  if (!tempPend && millis() - tTemp >= 1000) { ds.requestTemperatures(); tTemp = millis(); tempPend = true; }
  else if (tempPend && millis() - tTemp >= 800) {
    float t = ds.getTempCByIndex(0); lastTemp = t; lastTempQ = temp_quality(t); tempPend = false;
  }
}

static void drainQueues() {
  static Pkt pk; static Sum s;
  while (xQueueReceive(pktQ, &pk, 0) == pdTRUE) { if (!recOn && timeOk() && mqtt.connected()) mqtt.publish(T_ESP, pk.d, pk.len, false); }
  while (xQueueReceive(sumQ, &s, 0) == pdTRUE) { if (timeOk() && mqtt.connected()) { publishVib("A", s.ts, s.a); publishVib("B", s.ts, s.b); } }
}

// ---------- modo grabación por USB: "REC <segundos> [etiqueta]" ----------
static uint32_t recTarget = 0, recSent = 0;
static void recFinish() {
  recOn = false; Serial.write((const uint8_t*)"\nHSEND\n", 7);
  Serial.printf("HSINFO enviados=%u pedidos=%u perdidos=%u\n", (unsigned)recSent, (unsigned)recTarget, (unsigned)recDrops);
}
static void recService() {
  if (!recOn) return;
  static RecFrame rf; static int16_t inter[2 * N];
  while (recOn && xQueueReceive(recQ, &rf, 0) == pdTRUE) {
    for (int i = 0; i < N; i++) { inter[2 * i] = rf.f.a[i]; inter[2 * i + 1] = rf.f.b[i]; }
    uint8_t hdr[4] = {0xA5, 0x5A, (uint8_t)(rf.seq & 0xFF), (uint8_t)(rf.seq >> 8)};
    Serial.write(hdr, 4); Serial.write((const uint8_t*)inter, sizeof(inter));
    if (++recSent >= recTarget) recFinish();
  }
}
static void serialCmd() {
  static String line;
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch != '\n' && ch != '\r') { if (line.length() < 80) line += ch; continue; }
    line.trim(); String cmd = line; line = ""; if (!cmd.length() || recOn) continue;
    if (cmd.startsWith("REC ")) {
      int secs = cmd.substring(4).toInt(); if (secs < 1 || secs > 600) { Serial.println("HSERR segundos 1-600"); continue; }
      xQueueReset(recQ);
      recTarget = (uint32_t)((float)secs * FS / N); recSent = 0; recDrops = 0; recSeq = 0;
      Serial.printf("HSREC fs=%d canales=2 n=%d tramas=%u formato=int16le_AB\n", (int)FS, N, (unsigned)recTarget);
      recOn = true;
    } else if (cmd == "STAT") {
      Serial.printf("HSSTAT wifi=%d mqtt=%d ntp=%d adcErr=%u dropTramas=%u heap=%u presionRaw=%u\n", WiFi.status() == WL_CONNECTED, mqtt.connected(), timeOk(),
                    (unsigned)adcErr, (unsigned)dropFrames, (unsigned)ESP.getFreeHeap(), (unsigned)(pCnt ? pSum / pCnt : 0));
    } else Serial.println("HSERR comandos: REC <seg> | STAT");
  }
}

void setup() {
  Serial.setTxBufferSize(4096); Serial.begin(SERIAL_BAUD);
  delay(1500);   // dar tiempo a abrir el monitor serie para ver el diagnóstico de arranque
  frameQ = xQueueCreate(8, sizeof(Frame)); pktQ = xQueueCreate(40, sizeof(Pkt)); sumQ = xQueueCreate(4, sizeof(Sum)); recQ = xQueueCreate(24, sizeof(RecFrame));
  ds.begin(); ds.setWaitForConversion(false);
  WiFi.persistent(false);
  WiFi.onEvent(hsWifiEvt);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);          // sin ahorro de energía: conexión más estable
  wifiScan();                    // muestra qué redes ve la ESP32 (solo 2,4 GHz)
  Serial.printf("HSWIFI conectando a '%s' ...\n", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  tNet = millis();
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  mqtt.setServer(MQTT_HOST, MQTT_PORT); mqtt.setBufferSize(512); mqtt.setCallback(mqttCb);
  adcInit();
  xTaskCreatePinnedToCore(adcTask, "adc", 6144, nullptr, 6, nullptr, 1);
  xTaskCreatePinnedToCore(dspTask, "dsp", 8192, nullptr, 5, nullptr, 1);
  tSec = millis();
}

void loop() {
  netTick(); drainQueues(); secondTick(); tempTick(); serialCmd(); recService();
  if (millis() - tDiag > 10000 && mqtt.connected() && timeOk()) {
    tDiag = millis(); char b[160];
    snprintf(b, sizeof b, "{\"ts\":%llu,\"adc_err\":%u,\"drop_tramas\":%u,\"rssi\":%d,\"heap\":%u}", (unsigned long long)nowMs(), (unsigned)adcErr, (unsigned)dropFrames, WiFi.RSSI(), (unsigned)ESP.getFreeHeap());
    mqtt.publish(T_DIAG, b);
  }
  delay(1);
}
