"""Ingeniería de características y estimación de posición para HydroSense IA.

Este módulo lo comparten exactamente igual el entrenamiento (`entrenar.py`)
y la inferencia en vivo (`inferencia.py`) para evitar desalineación de features.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
import math
from typing import Iterable, Sequence

import numpy as np

CLASES: tuple[str, ...] = ("normal", "fuga", "ruido_externo")
INDICE_A_CLASE: dict[int, str] = {i: c for i, c in enumerate(CLASES)}
CLASE_A_INDICE: dict[str, int] = {c: i for i, c in enumerate(CLASES)}

VENTANA_SEG_DEFAULT = 6
DELTA_PRESION_PASOS = 10

NOMBRES_FEATURES_BASE: tuple[str, ...] = (
    "max_d_rms",
    "min_d_rms",
    "abs_diff_d_rms",
    "signed_diff_d_rms",
    "max_rel_rms",
    "min_rel_rms",
    "max_d_out",
    "min_d_out",
    "abs_diff_d_out",
    "min_d_infrac",
    "max_d_infrac",
    "a_b1_frac",
    "b_b1_frac",
    "mean_b23_frac",
    "d_presion_base",
    "d_presion_10s",
    "a_rms_ratio_base",
    "b_rms_ratio_base",
)

AGREGACIONES_VENTANA: tuple[str, ...] = ("mean", "std", "last", "slope")


def nombres_features_ventana() -> list[str]:
    return [f"{nombre}_{agg}" for agg in AGREGACIONES_VENTANA for nombre in NOMBRES_FEATURES_BASE]


@dataclass
class MuestraSegundo:
    """Par sincronizado (~1 Hz) de vibración en Pinzas A y B + presión opcional."""

    ts_ms: int
    a_rms: float
    a_b1: float
    a_b2: float
    a_b3: float
    b_rms: float
    b_b1: float
    b_b2: float
    b_b3: float
    presion_kpa: float | None = None
    etiqueta: int | None = None

    def intercambiar_pinzas(self) -> "MuestraSegundo":
        """Crea copia simétrica A <-> B (para data augmentation sin sesgo espacial)."""
        return MuestraSegundo(
            ts_ms=self.ts_ms,
            a_rms=self.b_rms,
            a_b1=self.b_b1,
            a_b2=self.b_b2,
            a_b3=self.b_b3,
            b_rms=self.a_rms,
            b_b1=self.a_b1,
            b_b2=self.a_b2,
            b_b3=self.a_b3,
            presion_kpa=self.presion_kpa,
            etiqueta=self.etiqueta,
        )


@dataclass
class LineaBase:
    """Mediana de referencia en operación normal (para normalizar cambios)."""

    a_rms: float
    b_rms: float
    a_out: float
    b_out: float
    a_infrac: float
    b_infrac: float
    presion_kpa: float

    def a_dict(self) -> dict[str, float]:
        return {k: round(float(v), 5) for k, v in asdict(self).items()}

    @classmethod
    def desde_dict(cls, datos: dict[str, float]) -> "LineaBase":
        return cls(
            a_rms=float(datos["a_rms"]),
            b_rms=float(datos["b_rms"]),
            a_out=float(datos["a_out"]),
            b_out=float(datos["b_out"]),
            a_infrac=float(datos["a_infrac"]),
            b_infrac=float(datos["b_infrac"]),
            presion_kpa=float(datos["presion_kpa"]),
        )

    def intercambiar_pinzas(self) -> "LineaBase":
        return LineaBase(
            a_rms=self.b_rms,
            b_rms=self.a_rms,
            a_out=self.b_out,
            b_out=self.a_out,
            a_infrac=self.b_infrac,
            b_infrac=self.a_infrac,
            presion_kpa=self.presion_kpa,
        )


def descomponer_bandas(rms_total: float, b1: float, b2: float, b3: float) -> tuple[float, float]:
    """Calcula energía RMS fuera de 300-2000 Hz (`outband`) y fracción en banda (`infrac`)."""
    tot_sq = max(rms_total * rms_total, 1e-6)
    in_sq = b1 * b1 + b2 * b2 + b3 * b3
    outband = math.sqrt(max(0.0, tot_sq - in_sq))
    infrac = min(1.0, in_sq / tot_sq)
    return outband, infrac


def calcular_linea_base(muestras: Sequence[MuestraSegundo], presion_default: float = 225.0) -> LineaBase:
    """Estima la línea base usando medianas (robusta ante picos aislados)."""
    if not muestras:
        return LineaBase(25.0, 25.0, 23.0, 23.0, 0.14, 0.14, presion_default)

    a_rms = [m.a_rms for m in muestras]
    b_rms = [m.b_rms for m in muestras]
    a_desc = [descomponer_bandas(m.a_rms, m.a_b1, m.a_b2, m.a_b3) for m in muestras]
    b_desc = [descomponer_bandas(m.b_rms, m.b_b1, m.b_b2, m.b_b3) for m in muestras]
    presiones = [m.presion_kpa for m in muestras if m.presion_kpa is not None and math.isfinite(m.presion_kpa)]

    return LineaBase(
        a_rms=float(np.median(a_rms)),
        b_rms=float(np.median(b_rms)),
        a_out=float(np.median([x[0] for x in a_desc])),
        b_out=float(np.median([x[0] for x in b_desc])),
        a_infrac=float(np.median([x[1] for x in a_desc])),
        b_infrac=float(np.median([x[1] for x in b_desc])),
        presion_kpa=float(np.median(presiones)) if presiones else presion_default,
    )


def extraer_vector_segundo(
    m: MuestraSegundo,
    base: LineaBase,
    presion_previa_10s: float | None = None,
) -> np.ndarray:
    """Extrae el vector de 18 características normalizadas respecto a `base`."""
    a_out, a_infrac = descomponer_bandas(m.a_rms, m.a_b1, m.a_b2, m.a_b3)
    b_out, b_infrac = descomponer_bandas(m.b_rms, m.b_b1, m.b_b2, m.b_b3)

    base_a = max(base.a_rms, 1.0)
    base_b = max(base.b_rms, 1.0)

    d_rms_a = m.a_rms - base.a_rms
    d_rms_b = m.b_rms - base.b_rms
    rel_a = d_rms_a / base_a
    rel_b = d_rms_b / base_b

    d_out_a = a_out - base.a_out
    d_out_b = b_out - base.b_out
    d_inf_a = a_infrac - base.a_infrac
    d_inf_b = b_infrac - base.b_infrac

    a_b1_f = m.a_b1 / max(m.a_rms, 1e-6)
    b_b1_f = m.b_b1 / max(m.b_rms, 1e-6)
    mean_b23_f = 0.5 * (
        (m.a_b2 + m.a_b3) / max(m.a_rms, 1e-6)
        + (m.b_b2 + m.b_b3) / max(m.b_rms, 1e-6)
    )

    if m.presion_kpa is not None and math.isfinite(m.presion_kpa):
        d_pres_base = max(-50.0, min(50.0, m.presion_kpa - base.presion_kpa))
        if presion_previa_10s is not None and math.isfinite(presion_previa_10s):
            d_pres_10s = max(-30.0, min(30.0, m.presion_kpa - presion_previa_10s))
        else:
            d_pres_10s = 0.0
    else:
        d_pres_base = 0.0
        d_pres_10s = 0.0

    return np.array(
        [
            max(d_rms_a, d_rms_b),
            min(d_rms_a, d_rms_b),
            abs(d_rms_b - d_rms_a),
            d_rms_b - d_rms_a,
            max(rel_a, rel_b),
            min(rel_a, rel_b),
            max(d_out_a, d_out_b),
            min(d_out_a, d_out_b),
            abs(d_out_b - d_out_a),
            min(d_inf_a, d_inf_b),
            max(d_inf_a, d_inf_b),
            a_b1_f,
            b_b1_f,
            mean_b23_f,
            d_pres_base,
            d_pres_10s,
            m.a_rms / base_a,
            m.b_rms / base_b,
        ],
        dtype=np.float32,
    )


def resumir_ventana(matriz_ventana: np.ndarray) -> np.ndarray:
    """Resume una ventana temporal (T, F) en 4*F features: media, std, último valor y pendiente."""
    if matriz_ventana.ndim != 2 or matriz_ventana.shape[0] == 0:
        raise ValueError("La ventana debe ser un arreglo 2D no vacío (T, F)")
    media = np.mean(matriz_ventana, axis=0)
    desv = np.std(matriz_ventana, axis=0)
    ultimo = matriz_ventana[-1]
    if matriz_ventana.shape[0] > 1:
        pendiente = (matriz_ventana[-1] - matriz_ventana[0]) / float(matriz_ventana.shape[0] - 1)
    else:
        pendiente = np.zeros_like(ultimo)
    return np.concatenate([media, desv, ultimo, pendiente]).astype(np.float32)


def construir_ventanas_sesion(
    muestras: Sequence[MuestraSegundo],
    base: LineaBase,
    ventana_seg: int = VENTANA_SEG_DEFAULT,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Construye tensores X_resumen (N, 4*F), X_seq (N, T, F) y etiquetas y (N,) de una sesión continua."""
    if len(muestras) < ventana_seg:
        n_f = len(NOMBRES_FEATURES_BASE)
        return (
            np.empty((0, 4 * n_f), dtype=np.float32),
            np.empty((0, ventana_seg, n_f), dtype=np.float32),
            np.empty((0,), dtype=np.int64),
        )

    vectores: list[np.ndarray] = []
    presiones_ok: list[float | None] = []
    ultima_p: float | None = None

    for i, m in enumerate(muestras):
        p_actual = m.presion_kpa if (m.presion_kpa is not None and math.isfinite(m.presion_kpa)) else ultima_p
        if p_actual is not None:
            ultima_p = p_actual
        presiones_ok.append(p_actual)
        idx_prev = max(0, i - DELTA_PRESION_PASOS)
        p_prev = presiones_ok[idx_prev] if i >= 2 else p_actual
        m_sync = MuestraSegundo(
            ts_ms=m.ts_ms,
            a_rms=m.a_rms,
            a_b1=m.a_b1,
            a_b2=m.a_b2,
            a_b3=m.a_b3,
            b_rms=m.b_rms,
            b_b1=m.b_b1,
            b_b2=m.b_b2,
            b_b3=m.b_b3,
            presion_kpa=p_actual,
            etiqueta=m.etiqueta,
        )
        vectores.append(extraer_vector_segundo(m_sync, base, p_prev))

    mat = np.stack(vectores, axis=0)  # (L, F)
    xs_res: list[np.ndarray] = []
    xs_seq: list[np.ndarray] = []
    ys: list[int] = []

    for fin in range(ventana_seg, len(muestras) + 1):
        sub = mat[fin - ventana_seg : fin]
        et = muestras[fin - 1].etiqueta
        xs_res.append(resumir_ventana(sub))
        xs_seq.append(sub)
        ys.append(-1 if et is None else int(et))

    return np.stack(xs_res, axis=0), np.stack(xs_seq, axis=0), np.array(ys, dtype=np.int64)


def estimar_pinza_y_posicion(
    muestras_recientes: Iterable[MuestraSegundo],
    base: LineaBase,
    pos_a_m: float = 1.0,
    pos_b_m: float = 2.0,
    longitud_m: float = 4.0,
    alpha_atenuacion: float = 1.2,
    offset_m: float = 0.0,
) -> tuple[str, float, str]:
    """Estima qué pinza ('A'|'B') recibe más señal de fuga y la posición aproximada en metros.

    Combina:
    - Exceso de energía neta ΔE = max(0, rms^2 - base^2) por atenuación exponencial en PVC:
      x = x_medio + (1 / (2 * alpha)) * ln(ΔE_B / ΔE_A)
    - Manejo robusto de lazos con desvío de caudal (donde una pinza sube y la otra baja).
    """
    rec = list(muestras_recientes)
    if not rec:
        medio = round((pos_a_m + pos_b_m) / 2.0, 2)
        return "B", medio, "Tramo central"

    a_rms = float(np.median([m.a_rms for m in rec]))
    b_rms = float(np.median([m.b_rms for m in rec]))

    d_a = a_rms - base.a_rms
    d_b = b_rms - base.b_rms
    pinza = "B" if d_b >= d_a else "A"

    # Exceso de energía neta sobre la línea base (cuentas^2)
    de_a = max(0.0, a_rms * a_rms - base.a_rms * base.a_rms)
    de_b = max(0.0, b_rms * b_rms - base.b_rms * base.b_rms)

    lo = min(pos_a_m, pos_b_m)
    hi = max(pos_a_m, pos_b_m)
    medio = 0.5 * (pos_a_m + pos_b_m)
    span = max(abs(pos_b_m - pos_a_m), 0.25)
    signo_b = 1.0 if pos_b_m >= pos_a_m else -1.0
    alpha = max(alpha_atenuacion, 0.15)

    umbral_energia = 15.0
    if de_a > umbral_energia and de_b > umbral_energia:
        # Ambas pinzas ven aumento real: fórmula física de atenuación logarítmica
        razon = de_b / de_a
        desplazamiento = (1.0 / (2.0 * alpha)) * math.log(razon)
        desplazamiento = max(-0.6 * span, min(0.6 * span, desplazamiento))
        pos_est = medio + signo_b * desplazamiento
    elif de_b > umbral_energia and de_a <= umbral_energia:
        # Solo B sube (típico cuando la fuga está pegada a B o hay desvío en T hacia B)
        fuerza = min(1.0, math.sqrt(de_b) / max(base.b_rms * 0.65, 8.0))
        pos_est = medio + signo_b * span * (0.20 + 0.30 * fuerza)
    elif de_a > umbral_energia and de_b <= umbral_energia:
        fuerza = min(1.0, math.sqrt(de_a) / max(base.a_rms * 0.65, 8.0))
        pos_est = medio - signo_b * span * (0.20 + 0.30 * fuerza)
    else:
        # Fallback suave proporcional a la diferencia de deltas
        denom = abs(d_a) + abs(d_b) + 1e-6
        sesgo = (d_b - d_a) / denom
        pos_est = medio + signo_b * span * 0.35 * sesgo

    pos_est = pos_est + offset_m
    pos_est = max(0.1, min(max(longitud_m - 0.1, 0.2), pos_est))
    pos_est = round(float(pos_est), 2)

    t = (pos_est - lo) / max(hi - lo, 0.1)
    nombre_lo = "A" if pos_a_m <= pos_b_m else "B"
    nombre_hi = "B" if pos_a_m <= pos_b_m else "A"
    if t <= 0.30:
        zona = f"Cerca de Pinza {nombre_lo}"
    elif t >= 0.70:
        zona = f"Cerca de Pinza {nombre_hi}"
    else:
        zona = "Tramo central (entre A y B)"

    return pinza, pos_est, zona
