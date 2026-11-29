"""Carga, limpieza, sincronización y auditoría de CSV exportados por HydroSense.

Soporta cualquier carpeta o lista de CSV generados desde el dashboard:
- `vibracion-hydrosense*.csv` (`pinza,fecha_hora,rms_total,rms_b1,rms_b2,rms_b3,n_muestras,calidad[,etiqueta]`)
- `presion-hydrosense*.csv` (`pinza,fecha_hora,presion_kpa,calidad[,etiqueta]`)

Filtra automáticamente `calidad != 'ok'` (incluyendo los `sin_senal` falsos),
detecta cortes temporales (`> 10 s`), recorta márgenes de borde para evitar
contaminación al abrir/cerrar válvulas y empareja Pinza A + B + Presión.
"""

from __future__ import annotations

import argparse
import csv
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
import sys
from typing import Sequence

from features import CLASES, LineaBase, MuestraSegundo, calcular_linea_base

BRECHA_SESION_MS = 10_000
TOLERANCIA_PRESION_MS = 3_000


@dataclass
class SesionLimpia:
    id_sesion: str
    origen: str
    etiqueta: int
    muestras: list[MuestraSegundo]
    recortadas_inicio: int
    recortadas_fin: int


@dataclass
class AuditoriaDatos:
    archivos_vib: int
    archivos_pres: int
    filas_vib_ok: int
    filas_vib_descartadas: int
    filas_pres_ok: int
    filas_pres_descartadas: int
    sesiones: list[SesionLimpia]
    linea_base: LineaBase


def _parse_iso_ms(texto: str) -> int:
    iso = texto.strip()
    if iso.endswith("Z"):
        iso = iso[:-1] + "+00:00"
    return int(round(datetime.fromisoformat(iso).timestamp() * 1000))


def _inferir_etiqueta_nombre(ruta: Path) -> int | None:
    nombre = ruta.stem.lower()
    if "-normal" in nombre or "_normal" in nombre:
        return 0
    if "-fuga" in nombre or "_fuga" in nombre:
        return 1
    if "-ruido" in nombre or "_ruido" in nombre:
        return 2
    return None


def _leer_etiqueta(fila: dict[str, str], ruta: Path) -> int | None:
    crudo = (fila.get("etiqueta") or "").strip()
    if crudo in ("0", "1", "2"):
        return int(crudo)
    return _inferir_etiqueta_nombre(ruta)


def _cargar_presion(rutas: Sequence[Path]) -> tuple[list[tuple[int, float]], int, int]:
    puntos: list[tuple[int, float]] = []
    ok = 0
    descartadas = 0
    for ruta in rutas:
        with ruta.open("r", encoding="utf-8-sig", newline="") as fh:
            lector = csv.DictReader(fh)
            for fila in lector:
                calidad = (fila.get("calidad") or "").strip().lower()
                val_txt = (fila.get("presion_kpa") or "").strip()
                if calidad != "ok" or not val_txt:
                    descartadas += 1
                    continue
                try:
                    ts_ms = _parse_iso_ms(fila["fecha_hora"])
                    val = float(val_txt)
                except (KeyError, ValueError):
                    descartadas += 1
                    continue
                puntos.append((ts_ms, val))
                ok += 1
    puntos.sort(key=lambda x: x[0])
    return puntos, ok, descartadas


def _buscar_presion_cercana(
    ts_ms: int,
    presiones: Sequence[tuple[int, float]],
    cursor: int,
) -> tuple[float | None, int]:
    n = len(presiones)
    if n == 0:
        return None, 0
    while cursor + 1 < n and presiones[cursor + 1][0] <= ts_ms:
        cursor += 1
    mejor_val: float | None = None
    mejor_dist = TOLERANCIA_PRESION_MS + 1
    for idx in (cursor, cursor + 1):
        if 0 <= idx < n:
            dist = abs(presiones[idx][0] - ts_ms)
            if dist < mejor_dist:
                mejor_dist = dist
                mejor_val = presiones[idx][1]
    return (mejor_val if mejor_dist <= TOLERANCIA_PRESION_MS else None), cursor


def descubrir_csvs(entradas: Sequence[str | Path]) -> tuple[list[Path], list[Path]]:
    """Separa CSVs de vibración y presión inspeccionando encabezados."""
    archivos: list[Path] = []
    for item in entradas:
        p = Path(item)
        if p.is_dir():
            archivos.extend(sorted(p.rglob("*.csv")))
        elif p.is_file() and p.suffix.lower() == ".csv":
            archivos.append(p)

    vistos: set[Path] = set()
    vib_files: list[Path] = []
    pres_files: list[Path] = []

    for ruta in archivos:
        resuelta = ruta.resolve()
        if resuelta in vistos:
            continue
        vistos.add(resuelta)
        try:
            with ruta.open("r", encoding="utf-8-sig", newline="") as fh:
                encabezado = next(csv.reader(fh), [])
        except OSError:
            continue
        cols = {c.strip().lower() for c in encabezado}
        if {"pinza", "fecha_hora", "rms_total", "rms_b1", "rms_b2", "rms_b3"}.issubset(cols):
            vib_files.append(ruta)
        elif {"fecha_hora", "presion_kpa"}.issubset(cols):
            pres_files.append(ruta)

    return vib_files, pres_files


def cargar_sesiones(
    entradas: Sequence[str | Path],
    recorte_seg: int = 5,
    recorte_inicio_seg: int | None = None,
    recorte_fin_seg: int | None = None,
) -> AuditoriaDatos:
    """Carga, sincroniza y limpia todas las sesiones etiquetadas encontradas en `entradas`."""
    vib_files, pres_files = descubrir_csvs(entradas)
    if not vib_files:
        raise FileNotFoundError("No se encontró ningún CSV de vibración válido en las rutas indicadas.")

    presiones, pres_ok, pres_bad = _cargar_presion(pres_files)
    rec_ini = recorte_seg if recorte_inicio_seg is None else recorte_inicio_seg
    rec_fin = recorte_seg if recorte_fin_seg is None else recorte_fin_seg

    vib_ok = 0
    vib_bad = 0
    sesiones: list[SesionLimpia] = []

    for ruta in vib_files:
        por_ts: dict[int, dict[str, tuple[float, float, float, float, int | None]]] = {}
        with ruta.open("r", encoding="utf-8-sig", newline="") as fh:
            lector = csv.DictReader(fh)
            for fila in lector:
                calidad = (fila.get("calidad") or "").strip().lower()
                pinza = (fila.get("pinza") or "").strip().upper()
                if calidad != "ok" or pinza not in ("A", "B"):
                    vib_bad += 1
                    continue
                etiqueta = _leer_etiqueta(fila, ruta)
                if etiqueta is None:
                    vib_bad += 1
                    continue
                try:
                    ts_ms = _parse_iso_ms(fila["fecha_hora"])
                    rms = float(fila["rms_total"])
                    b1 = float(fila["rms_b1"])
                    b2 = float(fila["rms_b2"])
                    b3 = float(fila["rms_b3"])
                except (KeyError, ValueError):
                    vib_bad += 1
                    continue
                por_ts.setdefault(ts_ms, {})[pinza] = (rms, b1, b2, b3, etiqueta)
                vib_ok += 1

        # Emparejar timestamps donde existan tanto A como B
        pares: list[MuestraSegundo] = []
        cursor_p = 0
        for ts_ms in sorted(por_ts.keys()):
            par = por_ts[ts_ms]
            if "A" not in par or "B" not in par:
                continue
            a = par["A"]
            b = par["B"]
            et = a[4] if a[4] is not None else b[4]
            if et is None:
                continue
            p_val, cursor_p = _buscar_presion_cercana(ts_ms, presiones, cursor_p)
            pares.append(
                MuestraSegundo(
                    ts_ms=ts_ms,
                    a_rms=a[0],
                    a_b1=a[1],
                    a_b2=a[2],
                    a_b3=a[3],
                    b_rms=b[0],
                    b_b1=b[1],
                    b_b2=b[2],
                    b_b3=b[3],
                    presion_kpa=p_val,
                    etiqueta=et,
                )
            )

        if not pares:
            continue

        # Dividir en bloques continuos por saltos de tiempo > BRECHA_SESION_MS o cambio de etiqueta
        inicio = 0
        sub_idx = 0
        for i in range(1, len(pares) + 1):
            corte = (
                i == len(pares)
                or (pares[i].ts_ms - pares[i - 1].ts_ms) > BRECHA_SESION_MS
                or pares[i].etiqueta != pares[i - 1].etiqueta
            )
            if corte:
                bloque = pares[inicio:i]
                sub_idx += 1
                inicio = i
                # Recortar bordes para evitar contaminación al abrir/cerrar válvulas o tocar el tubo
                r_ini = min(rec_ini, max(0, (len(bloque) - 10) // 2))
                r_fin = min(rec_fin, max(0, (len(bloque) - 10) // 2))
                recortado = bloque[r_ini : len(bloque) - r_fin if r_fin > 0 else len(bloque)]
                if not recortado:
                    continue
                et_bloque = int(recortado[0].etiqueta or 0)
                sesiones.append(
                    SesionLimpia(
                        id_sesion=f"{ruta.stem}#{sub_idx}",
                        origen=ruta.name,
                        etiqueta=et_bloque,
                        muestras=recortado,
                        recortadas_inicio=r_ini,
                        recortadas_fin=r_fin,
                    )
                )

    if not sesiones:
        raise ValueError(
            "Se leyeron CSV de vibración, pero no hubo pares A+B con etiqueta (0, 1 o 2). "
            "Exporta con etiqueta o usa sufijos -normal / -fuga / -ruido."
        )

    muestras_normales = [m for s in sesiones if s.etiqueta == 0 for m in s.muestras]
    muestras_base = muestras_normales if muestras_normales else [m for s in sesiones for m in s.muestras]
    linea_base = calcular_linea_base(muestras_base)

    return AuditoriaDatos(
        archivos_vib=len(vib_files),
        archivos_pres=len(pres_files),
        filas_vib_ok=vib_ok,
        filas_vib_descartadas=vib_bad,
        filas_pres_ok=pres_ok,
        filas_pres_descartadas=pres_bad,
        sesiones=sesiones,
        linea_base=linea_base,
    )


def imprimir_auditoria(aud: AuditoriaDatos) -> None:
    print("=== AUDITORÍA DE DATOS HYDROSENSE ===")
    print(f"Archivos CSV: {aud.archivos_vib} vibración, {aud.archivos_pres} presión")
    print(f"Filas vibración: {aud.filas_vib_ok} ok / {aud.filas_vib_descartadas} descartadas")
    print(f"Filas presión:   {aud.filas_pres_ok} ok / {aud.filas_pres_descartadas} descartadas (sin_senal/vacías)")
    print(
        f"Línea base normal: A_rms={aud.linea_base.a_rms:.2f}, B_rms={aud.linea_base.b_rms:.2f}, "
        f"P={aud.linea_base.presion_kpa:.2f} kPa"
    )
    print(f"Sesiones limpias ({len(aud.sesiones)}):")
    conteo_clase = {0: 0, 1: 0, 2: 0}
    for s in aud.sesiones:
        conteo_clase[s.etiqueta] = conteo_clase.get(s.etiqueta, 0) + len(s.muestras)
        con_p = sum(1 for m in s.muestras if m.presion_kpa is not None)
        print(
            f"  - {s.id_sesion:<36} clase={s.etiqueta} ({CLASES[s.etiqueta]:<13}) "
            f"pares={len(s.muestras):>4} (con P={con_p:>4}) recorte=-{s.recortadas_inicio}/-{s.recortadas_fin}s"
        )
    print("Totales por clase (segundos emparejados A+B):")
    for idx, nombre in enumerate(CLASES):
        print(f"  [{idx}] {nombre:<14}: {conteo_clase.get(idx, 0)} s")


def main() -> int:
    parser = argparse.ArgumentParser(description="Audita y limpia CSV exportados por HydroSense.")
    parser.add_argument("entradas", nargs="+", help="Carpetas o archivos CSV de vibración y presión")
    parser.add_argument("--recorte-seg", type=int, default=5, help="Segundos a recortar al inicio y fin de cada sesión (default: 5)")
    parser.add_argument("--recorte-inicio", type=int, default=None, help="Override segundos a recortar al inicio")
    parser.add_argument("--recorte-fin", type=int, default=None, help="Override segundos a recortar al final")
    args = parser.parse_args()

    try:
        aud = cargar_sesiones(
            args.entradas,
            recorte_seg=args.recorte_seg,
            recorte_inicio_seg=args.recorte_inicio,
            recorte_fin_seg=args.recorte_fin,
        )
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    imprimir_auditoria(aud)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
