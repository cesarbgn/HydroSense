// HydroSense - Firmware ESP32 de actuación (act01): torreta RGB, sirena (buzzer) y válvula opcional.
// Librería necesaria en Arduino IDE: PubSubClient (la misma que ya usa acquisition.ino).
// Comandos por Serial Monitor (115200 baud): TEST | STAT | VERDE | AMARILLO | ROJO | SIRENA ON | SIRENA OFF

#include <WiFi.h>
#include <PubSubClient.h>
#include <sys/time.h>
#include "config.h"

static WiFiClient wifi;
static PubSubClient mqtt(wifi);

static const char* T_EST  = "hydrosense/" NODO "/estado";
static const char* T_CMD  = "hydrosense/" NODO "/cmd";
static const char* T_ACK  = "hydrosense/" NODO "/ack";
static const char* T_TIME = "hydrosense/tiempo";

static uint32_t tNet = 0, tMqtt = 0;
static bool sirenaActiva = false;
static String colorTorreta = "verde";
static String estadoValvula = "abrir";

static uint64_t nowMs() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return (uint64_t)tv.tv_sec * 1000ULL + tv.tv_usec / 1000;
}

static bool timeOk() {
  return nowMs() > 1577836800000ULL;   // posterior a 2020-01-01 => reloj sincronizado
}

// ---------- Control físico de pines ----------
static inline int nivelRgb(bool on) {
  return RGB_ANODO_COMUN ? (on ? LOW : HIGH) : (on ? HIGH : LOW);
}

static void aplicarRgb(bool r, bool g, bool b) {
  digitalWrite(PIN_RGB_R, nivelRgb(r));
  digitalWrite(PIN_RGB_G, nivelRgb(g));
  digitalWrite(PIN_RGB_B, nivelRgb(b));
}

static bool aplicarTorreta(const String& cmd) {
  if (cmd == "verde") {
    aplicarRgb(false, true, false);
  } else if (cmd == "amarillo") {
    aplicarRgb(true, true, false);
  } else if (cmd == "rojo") {
    aplicarRgb(true, false, false);
  } else if (cmd == "apagar") {
    aplicarRgb(false, false, false);
  } else {
    return false;
  }
  colorTorreta = cmd;
  return true;
}

static bool aplicarSirena(const String& cmd) {
  if (cmd == "encender") {
    sirenaActiva = true;
#if BUZZER_PASIVO
    tone(PIN_SIRENA, 2400);
#else
    digitalWrite(PIN_SIRENA, HIGH);
#endif
    return true;
  }
  if (cmd == "apagar") {
    sirenaActiva = false;
#if BUZZER_PASIVO
    noTone(PIN_SIRENA);
#endif
    digitalWrite(PIN_SIRENA, LOW);
    return true;
  }
  return false;
}

static bool aplicarValvula(const String& cmd) {
  if (cmd != "abrir" && cmd != "cerrar") return false;
  if (PIN_VALVULA < 0) return false;
  digitalWrite(PIN_VALVULA, cmd == "cerrar" ? HIGH : LOW);
  estadoValvula = cmd;
  return true;
}

// ---------- Parseo JSON simple (sin dependencias extra) ----------
static String jsonStr(const String& json, const char* clave) {
  String patron = String("\"") + clave + "\"";
  int p = json.indexOf(patron);
  if (p < 0) return "";
  p = json.indexOf(':', p + patron.length());
  if (p < 0) return "";
  int q1 = json.indexOf('"', p + 1);
  if (q1 < 0) return "";
  int q2 = json.indexOf('"', q1 + 1);
  if (q2 < 0) return "";
  return json.substring(q1 + 1, q2);
}

static long jsonInt(const String& json, const char* clave) {
  String patron = String("\"") + clave + "\"";
  int p = json.indexOf(patron);
  if (p < 0) return -1;
  p = json.indexOf(':', p + patron.length());
  if (p < 0) return -1;
  p++;
  while (p < (int)json.length() && (json[p] == ' ' || json[p] == '\t')) p++;
  if (p >= (int)json.length() || !isDigit(json[p])) return -1;
  return json.substring(p).toInt();
}

static void publicarAck(long idAccion, bool ok) {
  if (idAccion <= 0 || !mqtt.connected()) return;
  if (!timeOk()) {
    Serial.println("HSACT aviso: sin reloj sincronizado, ACK omitido hasta recibir hydrosense/tiempo");
    return;
  }
  char b[120];
  snprintf(b, sizeof(b), "{\"id_accion\":%ld,\"ok\":%s,\"ts\":%llu}",
           idAccion, ok ? "true" : "false", (unsigned long long)nowMs());
  mqtt.publish(T_ACK, b);
  Serial.printf("HSACT ack -> %s\n", b);
}

// ---------- Eventos Wi-Fi y MQTT ----------
static void hsWifiEvt(WiFiEvent_t ev, WiFiEventInfo_t info) {
  if (ev == ARDUINO_EVENT_WIFI_STA_DISCONNECTED)
    Serial.printf("HSWIFI desconectado razon=%d\n", info.wifi_sta_disconnected.reason);
  else if (ev == ARDUINO_EVENT_WIFI_STA_GOT_IP)
    Serial.printf("HSWIFI conectado ip=%s rssi=%d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
}

static void mqttCb(char* topic, byte* payload, unsigned int len) {
  if (strcmp(topic, T_TIME) == 0) {
    if (len == 0 || len >= 24) return;
    char buf[24];
    memcpy(buf, payload, len);
    buf[len] = '\0';
    uint64_t ms = strtoull(buf, nullptr, 10);
    if (ms <= 1577836800000ULL) return;
    struct timeval tv;
    tv.tv_sec = (time_t)(ms / 1000ULL);
    tv.tv_usec = (suseconds_t)((ms % 1000ULL) * 1000ULL);
    settimeofday(&tv, nullptr);
    return;
  }

  if (strcmp(topic, T_CMD) != 0) return;

  String msg;
  msg.reserve(len + 1);
  for (unsigned int i = 0; i < len; i++) msg += (char)payload[i];
  Serial.printf("HSACT cmd <- %s\n", msg.c_str());

  String actuador = jsonStr(msg, "actuador");
  String comando  = jsonStr(msg, "comando");
  long idAccion   = jsonInt(msg, "id_accion");

  bool ok = false;
  if (actuador == "torreta") ok = aplicarTorreta(comando);
  else if (actuador == "sirena") ok = aplicarSirena(comando);
  else if (actuador == "valvula") ok = aplicarValvula(comando);

  publicarAck(idAccion, ok);
}

static void netTick() {
  if (WiFi.status() != WL_CONNECTED) {
    if (millis() - tNet > 15000) {
      tNet = millis();
      WiFi.disconnect(false);
      WiFi.begin(WIFI_SSID, WIFI_PASS);
    }
    return;
  }
  if (!mqtt.connected() && millis() - tMqtt > 2000) {
    tMqtt = millis();
    String id = String("hs-") + NODO + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    if (mqtt.connect(id.c_str(), nullptr, nullptr, T_EST, 1, true, "offline")) {
      mqtt.publish(T_EST, "online", true);
      mqtt.subscribe(T_TIME);
      mqtt.subscribe(T_CMD, 1);
      Serial.printf("HSMQTT conectado broker=%s:%d (suscrito a %s y %s)\n", MQTT_HOST, MQTT_PORT, T_CMD, T_TIME);
    } else {
      Serial.printf("HSMQTT fallo state=%d broker=%s:%d ip_esp32=%s\n",
                    mqtt.state(), MQTT_HOST, MQTT_PORT, WiFi.localIP().toString().c_str());
    }
  }
  mqtt.loop();
}

// ---------- Prueba rápida de pines por Serial Monitor ----------
static void probarPines() {
  const int pines[4] = {12, 14, 27, 26};
  Serial.println("=== PRUEBA DE PINES (apagando todo primero) ===");
  aplicarRgb(false, false, false);
  aplicarSirena("apagar");
  delay(400);

  for (int i = 0; i < 4; i++) {
    int pin = pines[i];
    Serial.printf("-> Activando GPIO%d durante 2 segundos (fíjate qué color prende o si suena el buzzer)...\n", pin);
    pinMode(pin, OUTPUT);
    digitalWrite(pin, RGB_ANODO_COMUN && pin != PIN_SIRENA ? LOW : HIGH);
    delay(2000);
    digitalWrite(pin, RGB_ANODO_COMUN && pin != PIN_SIRENA ? HIGH : LOW);
    delay(400);
  }
  Serial.println("=== Fin de prueba. Restaurando torreta en verde ===");
  aplicarTorreta("verde");
}

static void serialCmd() {
  static String line;
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch != '\n' && ch != '\r') {
      if (line.length() < 80) line += ch;
      continue;
    }
    line.trim();
    String cmd = line;
    line = "";
    if (!cmd.length()) continue;
    cmd.toUpperCase();

    if (cmd == "TEST") probarPines();
    else if (cmd == "VERDE")    { aplicarTorreta("verde");    Serial.println("Torreta -> verde"); }
    else if (cmd == "AMARILLO") { aplicarTorreta("amarillo"); Serial.println("Torreta -> amarillo"); }
    else if (cmd == "ROJO")     { aplicarTorreta("rojo");     Serial.println("Torreta -> rojo"); }
    else if (cmd == "APAGAR")   { aplicarTorreta("apagar");   aplicarSirena("apagar"); Serial.println("Todo apagado"); }
    else if (cmd == "SIRENA ON")  { aplicarSirena("encender"); Serial.println("Sirena -> encendida"); }
    else if (cmd == "SIRENA OFF") { aplicarSirena("apagar");   Serial.println("Sirena -> apagada"); }
    else if (cmd == "STAT") {
      Serial.printf("HSSTAT wifi=%d mqtt=%d ntp=%d ip=%s rssi=%d torreta=%s sirena=%s\n",
                    WiFi.status() == WL_CONNECTED, mqtt.connected(), timeOk(),
                    WiFi.localIP().toString().c_str(), WiFi.RSSI(),
                    colorTorreta.c_str(), sirenaActiva ? "encendida" : "apagada");
    } else {
      Serial.println("Comandos: TEST | STAT | VERDE | AMARILLO | ROJO | SIRENA ON | SIRENA OFF | APAGAR");
    }
  }
}

void setup() {
  Serial.begin(SERIAL_BAUD);
  delay(1200);

  pinMode(PIN_RGB_R, OUTPUT);
  pinMode(PIN_RGB_G, OUTPUT);
  pinMode(PIN_RGB_B, OUTPUT);
  pinMode(PIN_SIRENA, OUTPUT);
  if (PIN_VALVULA >= 0) {
    pinMode(PIN_VALVULA, OUTPUT);
    digitalWrite(PIN_VALVULA, LOW);
  }

  aplicarSirena("apagar");
  aplicarTorreta("verde");

  WiFi.persistent(false);
  WiFi.onEvent(hsWifiEvt);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  Serial.printf("HSWIFI conectando a '%s' ...\n", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  tNet = millis();

  configTime(0, 0, "pool.ntp.org", "time.google.com");
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(512);
  mqtt.setCallback(mqttCb);

  Serial.println("HSACT listo. Escribe TEST en el Serial Monitor para identificar cada pin (12, 14, 27, 26).");
}

void loop() {
  netTick();
  serialCmd();
  delay(5);
}
