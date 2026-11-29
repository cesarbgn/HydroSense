// config.h - ajustes de HydroSense (nodo de adquisición). Edita esto antes de cargar el firmware.
#pragma once

#define WIFI_SSID   "CESAR 0235"
#define WIFI_PASS   "CESARBARRAGAN"
#define MQTT_HOST "192.168.137.1"      // IP de la Raspberry Pi (Mosquitto)
#define MQTT_PORT   1883
#define NODO        "acq01"

// Pines (ADC1; no usar ADC2 con Wi-Fi)
#define PIN_PIEZO_A 34                  // GPIO34 = ADC1_CH6
#define PIN_PIEZO_B 35                  // GPIO35 = ADC1_CH7
#define PIN_PRESION 32                  // GPIO32 = ADC1_CH4 (nodo del shunt)
#define PIN_ONEWIRE 4                   // DS18B20 con pull-up de 4STATE.7 k a 3V3

// Presión 4-20 mA: mide tu resistencia con multímetro y ponla aquí
#define SHUNT_OHMS  110.0f
#define PRESION_FONDO_KPA 500.0f        // transductor 0-0.5 MPa

// Muestreo: FS por canal = 16 kSPS (3 canales -> 48 kSPS totales en el ADC)
#define SERIAL_BAUD 921600
