// dsp.h - procesamiento de señal de HydroSense (sin dependencias de Arduino; se prueba en PC).
#pragma once
#include <math.h>
#include <stdint.h>
#include <string.h>

namespace hs {

constexpr int   N         = 512;          // muestras por trama (32 ms a 16 kSPS)
constexpr float FS        = 16000.f;      // muestras por segundo por canal
constexpr int   BIN_FIRST = 10;           // 312.5 Hz
constexpr int   BIN_LAST  = 64;           // 2000 Hz
constexpr int   NBINS     = BIN_LAST - BIN_FIRST + 1;   // 55
// Bandas del contrato (índices de bin, ancho de bin = FS/N = 31.25 Hz)
constexpr int B1_LO = 10, B1_HI = 22;     // 300-700 Hz
constexpr int B2_LO = 23, B2_HI = 38;     // 700-1200 Hz
constexpr int B3_LO = 39, B3_HI = 64;     // 1200-2000 Hz
constexpr float DB_SPAN = 72.f;           // 0 dB = 1 cuenta ADC -> int8 -128; 72 dB (~4000 cuentas) -> 127
constexpr int   SEC_FRAMES = 31;          // tramas por resumen de ~1 s (31*512 = 15872 muestras)

enum Q { Q_OK = 0, Q_SIN_SENAL = 1, Q_FUERA_RANGO = 2 };
inline const char* qstr(int q) { return q == Q_OK ? "ok" : (q == Q_SIN_SENAL ? "sin_senal" : "fuera_rango"); }

struct FrameOut {
  int8_t q[NBINS];            // espectro en dB comprimido a int8
  float  pb1, pb2, pb3;       // potencia por banda (cuentas^2)
  float  var;                 // varianza en el dominio del tiempo (sin DC)
  float  mean;                // media (DC) de la trama
  uint16_t clip;              // muestras saturadas
};

struct Dsp {
  float w[N], cosT[N / 2], sinT[N / 2], re[N], im[N];
  uint16_t rev[N];
  float S1 = 0, S2 = 0;

  Dsp() {
    const double PI2 = 6.283185307179586;
    for (int i = 0; i < N; i++) {
      w[i] = 0.5f - 0.5f * (float)cos(PI2 * i / N);   // Hann periódica
      S1 += w[i];
      S2 += w[i] * w[i];
    }
    for (int k = 0; k < N / 2; k++) { cosT[k] = (float)cos(PI2 * k / N); sinT[k] = (float)sin(PI2 * k / N); }
    int bits = 0; while ((1 << bits) < N) bits++;
    for (int i = 0; i < N; i++) {
      int r = 0; for (int b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      rev[i] = (uint16_t)r;
    }
  }

  void fft() {
    for (int i = 0; i < N; i++) { int j = rev[i]; if (j > i) { float t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (int len = 2; len <= N; len <<= 1) {
      int half = len >> 1, step = N / len;
      for (int i = 0; i < N; i += len) {
        for (int k = 0; k < half; k++) {
          float wr = cosT[k * step], wi = -sinT[k * step];
          int a = i + k, b = a + half;
          float tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr;        im[a] += ti;
        }
      }
    }
  }

  void frame(const int16_t* x, FrameOut& o) {
    float sum = 0; uint16_t clip = 0;
    for (int i = 0; i < N; i++) { sum += x[i]; if (x[i] <= 16 || x[i] >= 4079) clip++; }
    float mean = sum / N, var = 0;
    for (int i = 0; i < N; i++) { float d = x[i] - mean; var += d * d; re[i] = d * w[i]; im[i] = 0; }
    o.var = var / N; o.mean = mean; o.clip = clip;
    fft();
    o.pb1 = o.pb2 = o.pb3 = 0;
    for (int k = 1; k < N / 2; k++) {
      float m2 = re[k] * re[k] + im[k] * im[k];
      float p = 2.f * m2 / ((float)N * S2);                 // potencia unilateral (Parseval)
      if (k >= B1_LO && k <= B1_HI) o.pb1 += p;
      else if (k >= B2_LO && k <= B2_HI) o.pb2 += p;
      else if (k >= B3_LO && k <= B3_HI) o.pb3 += p;
    }
    for (int k = BIN_FIRST; k <= BIN_LAST; k++) {
      float amp = sqrtf(re[k] * re[k] + im[k] * im[k]) * 2.f / S1;   // amplitud pico de una senoide
      float db = 20.f * log10f(amp + 1e-6f);
      long v = lrintf(db / DB_SPAN * 255.f - 128.f);
      if (v < -128) v = -128;
      if (v > 127) v = 127;
      o.q[k - BIN_FIRST] = (int8_t)v;
    }
  }
};

// Resumen de ~1 s por canal
struct SecAccum {
  double pb1 = 0, pb2 = 0, pb3 = 0, var = 0, mean = 0; uint32_t frames = 0, clip = 0;
  void add(const FrameOut& o) { pb1 += o.pb1; pb2 += o.pb2; pb3 += o.pb3; var += o.var; mean += o.mean; clip += o.clip; frames++; }
  void reset() { *this = SecAccum(); }
};
struct SecOut { float rms, b1, b2, b3; uint32_t n; int q; };

constexpr float SENAL_RMS_MIN = 0.5f;   // por debajo: línea plana -> sin_senal (afinar con datos reales)

inline SecOut finalize(const SecAccum& a) {
  SecOut s{}; float f = a.frames ? 1.f / a.frames : 0.f;
  s.b1 = sqrtf((float)(a.pb1 * f)); s.b2 = sqrtf((float)(a.pb2 * f)); s.b3 = sqrtf((float)(a.pb3 * f));
  s.rms = sqrtf((float)(a.var * f)); s.n = a.frames * N;
  float mean = (float)(a.mean * f); float clipFrac = s.n ? (float)a.clip / s.n : 0.f;
  if (mean < 100.f || mean > 3995.f || s.rms < SENAL_RMS_MIN) s.q = Q_SIN_SENAL;
  else if (clipFrac > 0.01f) s.q = Q_FUERA_RANGO;
  else s.q = Q_OK;
  return s;
}

// ---- Presión 4-20 mA con resistencia shunt (mV medidos en el nodo del shunt) ----
struct Press { float kpa; int q; };
inline Press pressure_from_mv(float mv, float shunt_ohms, float full_kpa) {
  float mA = mv / shunt_ohms;
  Press p{0.f, Q_OK};
  if (mA < 3.5f) { p.q = Q_SIN_SENAL; return p; }            // lazo abierto o cable roto
  if (mA > 21.f) { p.q = Q_FUERA_RANGO; return p; }
  float k = (mA - 4.f) / 16.f * full_kpa;
  p.kpa = k < 0.f ? 0.f : k;
  return p;
}

// ---- Temperatura DS18B20 ----
inline int temp_quality(float c) {
  if (c <= -126.f) return Q_SIN_SENAL;          // DEVICE_DISCONNECTED_C = -127
  if (c > 84.9f && c < 85.1f) return Q_SIN_SENAL; // valor de arranque 85.0 = lectura no válida
  if (c < -10.f || c > 80.f) return Q_FUERA_RANGO;
  return Q_OK;
}

}  // namespace hs
