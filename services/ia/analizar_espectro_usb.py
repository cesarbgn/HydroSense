"""Diagnóstico espectral completo 0-8 kHz por USB usando el modo `REC` de `acquisition.ino`.

Permite descubrir exactamente dónde vive el >94% de energía fuera de 300-2000 Hz
(si está en < 300 Hz por bomba/estructura o en > 2000 Hz por silbido de fuga),
sin modificar ni volver a flashear el firmware de la ESP32.

Subcomandos:
  1. grabar   : envía `REC <seg>` por USB (921600 baud) y guarda crudo A/B en `.npz`
  2. analizar : compara PSD 0-8000 Hz (normal vs fuga [+ bomba opcional]), desglosa
                bandas, sugiere rangos `dsp.h`, calcula GCC-PHAT y genera PNG.
  3. demo     : autoprueba sintética (no requiere ESP32 conectada).
"""

from __future__ import annotations

import argparse
from pathlib import Path
import struct
import sys
import time

import numpy as np

FS_DEFAULT = 16000
N_FRAME = 512
FRAME_BYTES = 4 + 2 * N_FRAME * 2  # 0xA5 0x5A seq_lo seq_hi + 1024 int16le = 2052 B
HEADER_MAGIC = b"\xa5\x5a"

BANDAS_ANALISIS: list[tuple[str, float, float]] = [
    ("< 300 Hz (baja / bomba / 60Hz)", 31.25, 300.0),
    ("b1: 300–700 Hz", 300.0, 700.0),
    ("b2: 700–1200 Hz", 700.0, 1200.0),
    ("b3: 1200–2000 Hz", 1200.0, 2000.0),
    ("> 2000 Hz (aguda / chorro)", 2000.0, 8000.0),
]


def _grabar_usb(puerto: str, segundos: int, baud: int, salida: Path) -> int:
    try:
        import serial
    except ImportError:
        print("ERROR: Falta `pyserial`. Instálalo con: pip install pyserial", file=sys.stderr)
        return 1

    tramas_esperadas = int(segundos * FS_DEFAULT / N_FRAME)
    print(f"Abriendo {puerto} a {baud} baud (cierra Arduino Serial Monitor si está abierto)...")
    with serial.Serial(puerto, baudrate=baud, timeout=1.0) as ser:
        time.sleep(0.3)
        ser.reset_input_buffer()
        ser.write(f"REC {segundos}\n".encode("ascii"))
        ser.flush()

        # Esperar encabezado ASCII `HSREC ...`
        t0 = time.monotonic()
        inicio_ok = False
        while time.monotonic() - t0 < 5.0:
            linea = ser.readline().decode("ascii", errors="ignore").strip()
            if not linea:
                continue
            print(f"  ESP32: {linea}")
            if linea.startswith("HSREC "):
                inicio_ok = True
                break
            if linea.startswith("HSERR"):
                return 1
        if not inicio_ok:
            print("ERROR: La ESP32 no respondió `HSREC`. Verifica el puerto y que tenga `acquisition.ino`.", file=sys.stderr)
            return 1

        buf = bytearray()
        canales_a: list[np.ndarray] = []
        canales_b: list[np.ndarray] = []
        seqs: list[int] = []
        t_limite = time.monotonic() + segundos + 8.0

        while len(canales_a) < tramas_esperadas and time.monotonic() < t_limite:
            chunk = ser.read(4096)
            if chunk:
                buf.extend(chunk)
            while True:
                idx = buf.find(HEADER_MAGIC)
                if idx < 0:
                    if len(buf) > 1:
                        del buf[:-1]
                    break
                if idx > 0:
                    del buf[:idx]
                if len(buf) < FRAME_BYTES:
                    break
                seq = struct.unpack_from("<H", buf, 2)[0]
                datos = np.frombuffer(buf, dtype="<i2", count=2 * N_FRAME, offset=4).copy()
                del buf[:FRAME_BYTES]
                seqs.append(seq)
                canales_a.append(datos[0::2])
                canales_b.append(datos[1::2])
                if len(canales_a) >= tramas_esperadas:
                    break

        # Leer resumen final `HSINFO` si alcanzó a llegar
        time.sleep(0.15)
        cola = ser.read(512).decode("ascii", errors="ignore")
        for linea in cola.splitlines():
            if linea.startswith(("HSEND", "HSINFO")):
                print(f"  ESP32: {linea}")

    if not canales_a:
        print("ERROR: No se capturaron tramas válidas.", file=sys.stderr)
        return 1

    a = np.concatenate(canales_a).astype(np.int16)
    b = np.concatenate(canales_b).astype(np.int16)
    perdidas = 0
    for i in range(1, len(seqs)):
        salto = (seqs[i] - seqs[i - 1]) & 0xFFFF
        if salto > 1:
            perdidas += salto - 1

    salida.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(salida, a=a, b=b, fs=np.int32(FS_DEFAULT), tramas=np.int32(len(canales_a)), perdidas=np.int32(perdidas))
    dur = len(a) / FS_DEFAULT
    print(f"Guardado {salida}: {dur:.2f} s ({len(canales_a)} tramas, {perdidas} perdidas)")
    return 0


def calcular_psd_welch(senal: np.ndarray, fs: int = FS_DEFAULT, n_fft: int = N_FRAME) -> tuple[np.ndarray, np.ndarray]:
    """PSD unilateral promedio (cuentas^2 por bin) idéntica a la ventana Hann de `dsp.h`."""
    x = senal.astype(np.float64)
    n_tramas = len(x) // n_fft
    if n_tramas < 1:
        raise ValueError("Señal demasiado corta para FFT")
    bloques = x[: n_tramas * n_fft].reshape(n_tramas, n_fft)
    bloques = bloques - np.mean(bloques, axis=1, keepdims=True)

    # Ventana Hann periódica idéntica a dsp.h
    w = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(n_fft) / n_fft)
    s2 = float(np.sum(w * w))
    espectro = np.fft.rfft(bloques * w[None, :], axis=1)
    pot = (2.0 * (np.abs(espectro) ** 2)) / (n_fft * s2)
    pot[:, 0] = 0.0  # sin DC
    pot[:, -1] *= 0.5
    psd_media = np.mean(pot, axis=0)
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / fs)
    return freqs, psd_media


def gcc_phat_retardo(a: np.ndarray, b: np.ndarray, fs: int = FS_DEFAULT, f_lo: float = 300.0, f_hi: float = 6000.0, max_lag_ms: float = 10.0) -> tuple[float, float]:
    """Calcula retardo TDOA (ms) y nitidez del pico (pico/std) mediante GCC-PHAT paso banda."""
    n = min(len(a), len(b))
    n_fft = 1 << int(np.ceil(np.log2(max(n, 1024))))
    xa = a[:n].astype(np.float64) - np.mean(a[:n])
    xb = b[:n].astype(np.float64) - np.mean(b[:n])

    fa = np.fft.rfft(xa, n=n_fft)
    fb = np.fft.rfft(xb, n=n_fft)
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / fs)
    mascara = (freqs >= f_lo) & (freqs <= f_hi)

    r = fa * np.conj(fb)
    denom = np.abs(r) + 1e-12
    r_phat = np.where(mascara, r / denom, 0.0)
    cc = np.fft.irfft(r_phat, n=n_fft)

    max_shift = min(n_fft // 2 - 1, int(round((max_lag_ms / 1000.0) * fs)))
    cc_win = np.concatenate([cc[-max_shift:], cc[: max_shift + 1]])
    idx_max = int(np.argmax(np.abs(cc_win)))
    shift_muestras = idx_max - max_shift
    lag_ms = (shift_muestras / fs) * 1000.0
    snr_pico = float(np.abs(cc_win[idx_max]) / (np.std(cc_win) + 1e-12))
    return lag_ms, snr_pico


def _resumen_bandas(freqs: np.ndarray, psd: np.ndarray) -> list[tuple[str, float, float]]:
    tot = float(np.sum(psd)) + 1e-12
    out = []
    for nombre, lo, hi in BANDAS_ANALISIS:
        m = (freqs >= lo) & (freqs < hi if hi < 8000.0 else freqs <= hi)
        p = float(np.sum(psd[m]))
        out.append((nombre, float(np.sqrt(p)), 100.0 * p / tot))
    return out


def _analizar_archivos(ruta_normal: Path, ruta_fuga: Path, ruta_bomba: Path | None, ruta_grafica: Path) -> int:
    dn = np.load(ruta_normal)
    df = np.load(ruta_fuga)
    fs = int(dn["fs"]) if "fs" in dn else FS_DEFAULT
    db = np.load(ruta_bomba) if ruta_bomba is not None else None

    print(f"=== DIAGNÓSTICO ESPECTRAL 0–{fs // 2} Hz (fs={fs} Hz) ===")
    resultados_plot: dict[str, dict[str, np.ndarray]] = {}

    for canal, key in (("Pinza A", "a"), ("Pinza B", "b")):
        freqs, psd_n = calcular_psd_welch(dn[key], fs)
        _, psd_f = calcular_psd_welch(df[key], fs)
        psd_b = calcular_psd_welch(db[key], fs)[1] if db is not None else None
        resultados_plot[canal] = {"freqs": freqs, "normal": psd_n, "fuga": psd_f}
        if psd_b is not None:
            resultados_plot[canal]["bomba"] = psd_b

        rms_n = float(np.sqrt(np.sum(psd_n)))
        rms_f = float(np.sqrt(np.sum(psd_f)))
        print(f"\n--- {canal} | RMS total: Normal={rms_n:.2f} -> Fuga={rms_f:.2f} (Δ={rms_f - rms_n:+.2f}) ---")

        bn = _resumen_bandas(freqs, psd_n)
        bf = _resumen_bandas(freqs, psd_f)
        delta_psd = np.maximum(0.0, psd_f - psd_n)
        tot_delta = float(np.sum(delta_psd)) + 1e-12

        print(f"  {'Banda':<32} | {'Norm RMS (%E)':>15} | {'Fuga RMS (%E)':>15} | {'% del Δ Fuga':>12}")
        pct_baja = 0.0
        pct_media = 0.0
        pct_alta = 0.0
        for (nombre, r_n, p_n), (_, r_f, p_f), (_, lo, hi) in zip(bn, bf, BANDAS_ANALISIS):
            m = (freqs >= lo) & (freqs < hi if hi < 8000.0 else freqs <= hi)
            p_d = 100.0 * float(np.sum(delta_psd[m])) / tot_delta
            if hi <= 300.0:
                pct_baja += p_d
            elif lo >= 2000.0:
                pct_alta += p_d
            else:
                pct_media += p_d
            print(f"  {nombre:<32} | {r_n:7.2f} ({p_n:5.1f}%) | {r_f:7.2f} ({p_f:5.1f}%) | {p_d:10.1f}%")

        # Top 5 frecuencias donde más creció la fuga
        top_idx = np.argsort(delta_psd)[::-1][:5]
        picos = ", ".join(f"{freqs[i]:.0f} Hz (+{np.sqrt(delta_psd[i]):.1f})" for i in top_idx if delta_psd[i] > 0)
        print(f"  Picos dominantes de fuga: {picos or 'sin incremento neto'}")
        if rms_f > rms_n + 0.5:
            if pct_alta > 50.0:
                print("  -> Hallazgo: La fuga domina en > 2000 Hz (silbido agudo). Conviene subir b3 a 2000–6000 Hz en dsp.h.")
            elif pct_baja > 50.0:
                print("  -> Hallazgo: La fuga domina en < 300 Hz (vibración estructural/flujo). Conviene bajar b1 a 30–300 Hz en dsp.h.")
            else:
                print(f"  -> Hallazgo: Energía repartida (<300 Hz: {pct_baja:.0f}%, 300–2000 Hz: {pct_media:.0f}%, >2000 Hz: {pct_alta:.0f}%).")

    # Prueba rápida de correlación cruzada GCC-PHAT en fuga
    lag_full, snr_full = gcc_phat_retardo(df["a"], df["b"], fs, 300.0, 6000.0)
    lag_high, snr_high = gcc_phat_retardo(df["a"], df["b"], fs, 1500.0, 6500.0)
    print("\n--- Correlación cruzada acústica (GCC-PHAT entre Pinza A y Pinza B en Fuga) ---")
    print(f"  300–6000 Hz  : retardo Δt = {lag_full:+.3f} ms | nitidez pico = {snr_full:.1f}x std")
    print(f"  1500–6500 Hz : retardo Δt = {lag_high:+.3f} ms | nitidez pico = {snr_high:.1f}x std")
    print("  (Un pico > 6x std indica onda coherente útil para TDOA; < 5x std indica reverberación/ecos en la maqueta.)")

    # Generar gráfica comparativa PNG
    try:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        print("AVISO: Falta `matplotlib`; se omitió la gráfica PNG.")
        return 0

    fig, axes = plt.subplots(2, 1, figsize=(11, 7), sharex=True)
    for ax, canal in zip(axes, ("Pinza A", "Pinza B")):
        d = resultados_plot[canal]
        f = d["freqs"][1:]  # omitir DC
        db_n = 10.0 * np.log10(d["normal"][1:] + 1e-6)
        db_f = 10.0 * np.log10(d["fuga"][1:] + 1e-6)
        ax.plot(f, db_n, label="Normal", color="#2563eb", linewidth=1.4, alpha=0.9)
        ax.plot(f, db_f, label="Fuga", color="#dc2626", linewidth=1.5, alpha=0.9)
        if "bomba" in d:
            db_b = 10.0 * np.log10(d["bomba"][1:] + 1e-6)
            ax.plot(f, db_b, label="Bomba / Ruido", color="#d97706", linewidth=1.2, linestyle="--", alpha=0.85)

        ax.axvspan(0, 300, color="#fef3c7", alpha=0.45, label="< 300 Hz (fuera b1-b3)" if canal == "Pinza A" else None)
        ax.axvspan(300, 2000, color="#e0f2fe", alpha=0.35, label="300–2000 Hz (b1-b3 actuales)" if canal == "Pinza A" else None)
        ax.axvspan(2000, fs / 2, color="#fee2e2", alpha=0.30, label="> 2000 Hz (fuera b1-b3)" if canal == "Pinza A" else None)
        ax.set_ylabel("Potencia (dB rel. cuentas²)")
        ax.set_title(f"{canal} — Espectro completo 0–{fs // 2} Hz")
        ax.grid(True, linestyle=":", alpha=0.5)
        ax.legend(loc="upper right", fontsize=8.5, ncol=2)

    axes[-1].set_xlabel("Frecuencia (Hz)")
    axes[-1].set_xlim(0, fs / 2)
    fig.suptitle("HydroSense · Diagnóstico Espectral 0–8 kHz (Normal vs Fuga)", fontsize=12, fontweight="bold")
    fig.tight_layout()
    ruta_grafica.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(ruta_grafica, dpi=150)
    plt.close(fig)
    print(f"\nGráfica guardada en: {ruta_grafica}")
    return 0


def _ejecutar_demo(carpeta_tmp: Path) -> int:
    rng = np.random.default_rng(7)
    n = FS_DEFAULT * 4
    t = np.arange(n) / FS_DEFAULT

    # Normal: ruido de fondo + armónicos de bomba 60/120 Hz más fuertes en A
    ruido_n_a = 2048 + 22 * np.sin(2 * np.pi * 120 * t) + rng.normal(0, 14, n)
    ruido_n_b = 2048 + 14 * np.sin(2 * np.pi * 120 * t) + rng.normal(0, 12, n)

    # Fuga: chorro banda ancha centrado en ~3200 Hz con retardo de 1.25 ms entre B y A
    fuga_base = rng.normal(0, 1.0, n)
    # Filtro paso-banda simple en frecuencia (2500-4200 Hz)
    spec = np.fft.rfft(fuga_base)
    freqs = np.fft.rfftfreq(n, 1.0 / FS_DEFAULT)
    spec *= (freqs >= 2500) & (freqs <= 4200)
    chorro = np.fft.irfft(spec, n=n)
    chorro = chorro / (np.std(chorro) + 1e-9)

    lag_muestras = int(round(0.00125 * FS_DEFAULT))  # 20 muestras = 1.25 ms
    fuga_b = ruido_n_b + 26.0 * chorro
    fuga_a = ruido_n_a + 12.0 * np.roll(chorro, lag_muestras)

    carpeta_tmp.mkdir(parents=True, exist_ok=True)
    rn = carpeta_tmp / "demo_normal.npz"
    rf = carpeta_tmp / "demo_fuga.npz"
    rg = carpeta_tmp / "demo_espectro_0_8khz.png"
    np.savez_compressed(rn, a=ruido_n_a.astype(np.int16), b=ruido_n_b.astype(np.int16), fs=np.int32(FS_DEFAULT))
    np.savez_compressed(rf, a=fuga_a.astype(np.int16), b=fuga_b.astype(np.int16), fs=np.int32(FS_DEFAULT))
    return _analizar_archivos(rn, rf, None, rg)


def main() -> int:
    parser = argparse.ArgumentParser(description="Diagnóstico espectral 0-8 kHz por USB para HydroSense acq01.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_grab = sub.add_parser("grabar", help="Graba audio crudo 16 kSPS desde acq01 por USB (REC)")
    p_grab.add_argument("--puerto", required=True, help="Puerto serial (ej. COM5 en Windows, /dev/ttyUSB0 en Linux)")
    p_grab.add_argument("--segundos", type=int, default=10, help="Duración en segundos (1-600, default: 10)")
    p_grab.add_argument("--baud", type=int, default=921600, help="Velocidad serial (default: 921600)")
    p_grab.add_argument("--salida", required=True, help="Archivo de salida .npz")

    p_ana = sub.add_parser("analizar", help="Analiza capturas .npz y genera gráfica 0-8 kHz")
    p_ana.add_argument("--normal", required=True, help="Archivo .npz grabado en estado normal")
    p_ana.add_argument("--fuga", required=True, help="Archivo .npz grabado con fuga")
    p_ana.add_argument("--bomba", default=None, help="Archivo .npz opcional (bomba o ruido externo)")
    p_ana.add_argument("--grafica", default="espectro_0_8khz.png", help="Ruta de la gráfica PNG de salida")

    p_demo = sub.add_parser("demo", help="Autoprueba sintética sin ESP32 conectada")
    p_demo.add_argument("--salida-dir", default=str(Path(__file__).parent / "demo_usb"), help="Carpeta temporal para demo")

    args = parser.parse_args()
    if args.cmd == "grabar":
        return _grabar_usb(args.puerto, args.segundos, args.baud, Path(args.salida))
    if args.cmd == "analizar":
        return _analizar_archivos(
            Path(args.normal),
            Path(args.fuga),
            Path(args.bomba) if args.bomba else None,
            Path(args.grafica),
        )
    return _ejecutar_demo(Path(args.salida_dir))


if __name__ == "__main__":
    raise SystemExit(main())
