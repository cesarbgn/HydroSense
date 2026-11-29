// Pruebas en PC:  g++ -O2 -std=c++17 test_dsp.cpp -o test_dsp && ./test_dsp
#include "dsp.h"
#include <stdio.h>
#include <stdlib.h>
#include <random>
#include <vector>
using namespace hs;
static int fails = 0;
#define CHECK(c, ...) do { if (!(c)) { fails++; printf("FALLA: "); printf(__VA_ARGS__); printf("\n"); } } while (0)
static Dsp dsp;

static void tone(int16_t* x, double amp, double f, double ph = 0, double dc = 2048) {
  for (int i = 0; i < N; i++) x[i] = (int16_t)lrint(dc + amp * sin(6.283185307179586 * f * i / FS + ph));
}

int main() {
  int16_t x[N]; FrameOut o;
  // 1) Tono centrado en el bin 32 (1000 Hz), 100 cuentas pico -> rms de banda 2 = 100/sqrt2 = 70.71
  tone(x, 100, 1000.0); dsp.frame(x, o);
  float r2 = sqrtf(o.pb2);
  printf("tono 1 kHz: rms_b2=%.3f (esperado 70.71) rms_b1=%.3f rms_b3=%.3f var->rms=%.3f\n", r2, sqrtf(o.pb1), sqrtf(o.pb3), sqrtf(o.var));
  CHECK(fabsf(r2 - 70.71f) < 0.7f, "rms banda 2 fuera de tolerancia: %f", r2);
  CHECK(sqrtf(o.pb1) < 0.5f && sqrtf(o.pb3) < 0.5f, "fuga a otras bandas");
  CHECK(fabsf(sqrtf(o.var) - 70.71f) < 0.8f, "rms en tiempo != 70.71");
  // 2) Mapeo a int8: amplitud 100 -> 40 dB -> 40/72*255-128 = 13.7
  int q = o.q[32 - BIN_FIRST]; printf("int8 del bin 32: %d (esperado ~14)\n", q);
  CHECK(abs(q - 14) <= 1, "mapeo int8: %d", q);
  // 3) Tono no centrado (1015 Hz) y fase distinta: la energía sigue en banda 2
  tone(x, 100, 1015.0, 1.0); dsp.frame(x, o);
  printf("tono 1015 Hz: rms_b2=%.3f\n", sqrtf(o.pb2));
  CHECK(fabsf(sqrtf(o.pb2) - 70.71f) < 3.0f, "tono no centrado");
  // 4) Una senoide por banda: cada una cae en la banda que le toca
  double fr[3] = {500.0, 900.0, 1600.0}; float got[3];
  for (int b = 0; b < 3; b++) { tone(x, 80, fr[b]); dsp.frame(x, o); got[b] = b == 0 ? sqrtf(o.pb1) : (b == 1 ? sqrtf(o.pb2) : sqrtf(o.pb3)); }
  printf("bandas 500/900/1600 Hz: %.2f %.2f %.2f (esperado 56.57)\n", got[0], got[1], got[2]);
  for (int b = 0; b < 3; b++) CHECK(fabsf(got[b] - 56.57f) < 3.0f, "banda %d", b + 1);
  // 5) Ruido blanco sigma=50: rms_total ~ 50 y potencia por banda proporcional al número de bins
  std::mt19937 g(1); std::normal_distribution<double> nd(0, 50);
  SecAccum acc; for (int f = 0; f < SEC_FRAMES; f++) { for (int i = 0; i < N; i++) x[i] = (int16_t)lrint(2048 + nd(g)); dsp.frame(x, o); acc.add(o); }
  SecOut s = finalize(acc);
  float e1 = 50.f * sqrtf(13.f / 256.f), e2 = 50.f * sqrtf(16.f / 256.f), e3 = 50.f * sqrtf(26.f / 256.f);
  printf("ruido sigma 50: rms=%.2f b1=%.2f(%.2f) b2=%.2f(%.2f) b3=%.2f(%.2f) n=%u q=%s\n", s.rms, s.b1, e1, s.b2, e2, s.b3, e3, s.n, qstr(s.q));
  CHECK(fabsf(s.rms - 50.f) < 1.5f, "rms ruido"); CHECK(fabsf(s.b1 - e1) < 0.1f * e1, "b1 ruido");
  CHECK(fabsf(s.b2 - e2) < 0.1f * e2, "b2 ruido"); CHECK(fabsf(s.b3 - e3) < 0.1f * e3, "b3 ruido");
  CHECK(s.n == 31 * 512 && s.q == Q_OK, "n o q");
  // 6) Calidad: línea plana, pegado a tierra, saturación
  acc.reset(); for (int f = 0; f < SEC_FRAMES; f++) { for (int i = 0; i < N; i++) x[i] = 2048; dsp.frame(x, o); acc.add(o); }
  CHECK(finalize(acc).q == Q_SIN_SENAL, "línea plana debe ser sin_senal");
  acc.reset(); for (int f = 0; f < SEC_FRAMES; f++) { for (int i = 0; i < N; i++) x[i] = (int16_t)lrint(5 + nd(g) * 0.1); dsp.frame(x, o); acc.add(o); }
  CHECK(finalize(acc).q == Q_SIN_SENAL, "pegado a 0 V debe ser sin_senal");
  acc.reset(); for (int f = 0; f < SEC_FRAMES; f++) { for (int i = 0; i < N; i++) x[i] = (i % 8 < 4) ? 4090 : 100; dsp.frame(x, o); acc.add(o); }
  CHECK(finalize(acc).q == Q_FUERA_RANGO, "saturación debe ser fuera_rango");
  // 7) Presión 4-20 mA, shunt 120 ohm, fondo de escala 500 kPa
  Press p = pressure_from_mv(960.f, 120.f, 500.f); printf("960 mV -> %.2f kPa (esperado 125.00)\n", p.kpa);
  CHECK(p.q == Q_OK && fabsf(p.kpa - 125.f) < 0.01f, "presion 8 mA");
  p = pressure_from_mv(480.f, 120.f, 500.f);  CHECK(p.q == Q_OK && fabsf(p.kpa) < 0.01f, "4 mA = 0 kPa");
  p = pressure_from_mv(2400.f, 120.f, 500.f); CHECK(p.q == Q_OK && fabsf(p.kpa - 500.f) < 0.01f, "20 mA = 500 kPa");
  p = pressure_from_mv(30.f, 120.f, 500.f);   CHECK(p.q == Q_SIN_SENAL, "lazo abierto");
  p = pressure_from_mv(2900.f, 120.f, 500.f); CHECK(p.q == Q_FUERA_RANGO, "> 21 mA");
  // 8) Temperatura
  CHECK(temp_quality(-127.f) == Q_SIN_SENAL && temp_quality(85.f) == Q_SIN_SENAL && temp_quality(25.3f) == Q_OK && temp_quality(95.f) == Q_FUERA_RANGO, "calidad temperatura");
  printf(fails ? "\n%d PRUEBAS FALLARON\n" : "\nTODAS LAS PRUEBAS PASARON\n", fails);
  return fails ? 1 : 0;
}
