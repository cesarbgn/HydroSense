// config.h - ajustes de HydroSense (nodo de actuación act01). Edita esto antes de cargar el firmware.
#pragma once

// Red Wi-Fi (2.4 GHz) y broker MQTT (misma Zona móvil que acq01)
#define WIFI_SSID   "CESAR 0235"
#define WIFI_PASS   "CESARBARRAGAN"
#define MQTT_HOST   "192.168.137.1"
#define MQTT_PORT   1883
#define NODO        "act01"

// Pines soldados en tu ESP32-S: GPIO 12, 14, 27 y 26.
// Si al correr el comando "TEST" en el Serial Monitor algún color o el buzzer está
// en otro pin, solo intercambia los números aquí y vuelve a subir el sketch.
#define PIN_RGB_R   26    // Torreta - Rojo
#define PIN_RGB_G   27    // Torreta - Verde
#define PIN_RGB_B   14    // Torreta - Azul
#define PIN_SIRENA  12    // Sirena  - Buzzer (transistor)

// Válvula solenoide (pon el número de GPIO cuando la conectes; -1 = no instalada aún)
#define PIN_VALVULA -1

// Tipo de LED RGB:
//   0 = Cátodo común (pata común a GND; enciende con HIGH)  <-- más común
//   1 = Ánodo común  (pata común a 3V3/5V; enciende con LOW)
#define RGB_ANODO_COMUN 0

// Tipo de buzzer:
//   0 = Buzzer activo (suena solo con darle HIGH)
//   1 = Buzzer pasivo (requiere señal PWM / tone a 2400 Hz)
#define BUZZER_PASIVO 0

#define SERIAL_BAUD 115200
