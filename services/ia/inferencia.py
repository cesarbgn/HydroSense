"""Servicio de inferencia en vivo HydroSense (Raspberry Pi 4 + Coral TPU opcional).

Se suscribe a:
  - `hydrosense/acq01/vibracion` (resúmenes 1 Hz de Pinza A y Pinza B)
  - `hydrosense/acq01/proceso`   (presión 4-20 mA cada 1 s)

Publica cada ~1 s en:
  - `hydrosense/pi/deteccion`
    {"ts": ..., "pinza": "A"|"B", "clase": "normal"|"fuga"|"ruido_externo",
     "confianza": 0..1, "version_modelo": "...", "posicion_estimada_m": 1.65}

También incluye `--simular-csv <ruta>` para probar el clasificador de punta a punta
con grabaciones CSV sin necesidad de broker MQTT.
"""

from __future__ import annotations

import argparse
from collections import deque
import json
import math
import os
from pathlib import Path
import signal
import sys
import time
from typing import Any

import numpy as np

from features import (
    CLASES,
    DELTA_PRESION_PASOS,
    LineaBase,
    MuestraSegundo,
    calcular_linea_base,
    estimar_pinza_y_posicion,
    extraer_vector_segundo,
    resumir_ventana,
)


def _softmax(logits: np.ndarray) -> np.ndarray:
    z = logits - np.max(logits)
    e = np.exp(z)
    return e / np.sum(e)


class MotorInferencia:
    """Carga el modelo `.tflite` (si existe y hay runtime) o `.npz` en NumPy puro."""

    def __init__(self, carpeta_modelo: Path, usar_coral: bool = False) -> None:
        ruta_meta = carpeta_modelo / "modelo_meta.json"
        if not ruta_meta.exists():
            raise FileNotFoundError(
                f"No existe {ruta_meta}. Entrena primero con: python entrenar.py <carpeta_csvs>"
            )
        self.meta: dict[str, Any] = json.loads(ruta_meta.read_text(encoding="utf-8"))
        self.version: str = str(self.meta.get("version_modelo", "v1.0"))[:20]
        self.ventana_seg: int = int(self.meta.get("ventana_seg", 6))
        self.linea_base_modelo = LineaBase.desde_dict(self.meta["linea_base"])
        self.geometria: dict[str, float] = self.meta.get(
            "geometria",
            {"pos_a_m": 1.0, "pos_b_m": 2.0, "longitud_m": 4.0, "alpha_atenuacion": 1.2, "offset_m": 0.0},
        )

        self._tflite = None
        self._seq_media = None
        self._seq_desv = None
        self._pesos_np = None

        ruta_tflite = carpeta_modelo / "modelo_hydrosense.tflite"
        ruta_scaler_seq = carpeta_modelo / "modelo_hydrosense.seq_scaler.npz"
        if ruta_tflite.exists() and ruta_scaler_seq.exists():
            self._intentar_cargar_tflite(ruta_tflite, ruta_scaler_seq, usar_coral)

        if self._tflite is None:
            ruta_npz = carpeta_modelo / "modelo_hydrosense.npz"
            if not ruta_npz.exists():
                raise FileNotFoundError(f"No se encontró {ruta_npz}")
            data = np.load(ruta_npz)
            self._pesos_np = {k: data[k] for k in data.files}
            self.backend = "numpy"

    def _intentar_cargar_tflite(self, ruta_tflite: Path, ruta_scaler: Path, usar_coral: bool) -> None:
        interp_cls = None
        load_delegate = None
        for mod_name in ("ai_edge_litert.interpreter", "tflite_runtime.interpreter", "tensorflow.lite"):
            try:
                mod = __import__(mod_name, fromlist=["Interpreter", "load_delegate"])
                interp_cls = getattr(mod, "Interpreter")
                load_delegate = getattr(mod, "load_delegate", None)
                break
            except Exception:
                continue
        if interp_cls is None:
            return

        delegates = []
        if usar_coral and load_delegate is not None:
            for lib in ("libedgetpu.so.1", "edgetpu.dll"):
                try:
                    delegates = [load_delegate(lib)]
                    break
                except Exception:
                    pass

        try:
            interp = interp_cls(model_path=str(ruta_tflite), experimental_delegates=delegates or None)
            interp.allocate_tensors()
            sc = np.load(ruta_scaler)
            self._tflite = interp
            self._seq_media = sc["media"]
            self._seq_desv = sc["desv"]
            self.backend = "coral-tflite" if delegates else "cpu-tflite"
        except Exception as exc:
            print(f"AVISO: No se pudo cargar TFLite ({exc}); usando respaldo NumPy.", file=sys.stderr)
            self._tflite = None

    def predecir_proba(self, matriz_ventana: np.ndarray) -> np.ndarray:
        """Devuelve probabilidades [normal, fuga, ruido_externo] para una ventana (T, F)."""
        if self._tflite is not None:
            in_det = self._tflite.get_input_details()[0]
            out_det = self._tflite.get_output_details()[0]
            x = ((matriz_ventana - self._seq_media) / self._seq_desv).astype(np.float32)[None, :, :]
            if in_det["dtype"] == np.int8:
                scale, zero = in_det["quantization"]
                x_q = np.clip(np.round(x / scale + zero), -128, 127).astype(np.int8)
                self._tflite.set_tensor(in_det["index"], x_q)
            else:
                self._tflite.set_tensor(in_det["index"], x)
            self._tflite.invoke()
            out = self._tflite.get_tensor(out_det["index"])[0]
            if out_det["dtype"] == np.int8:
                scale, zero = out_det["quantization"]
                out = (out.astype(np.float32) - zero) * scale
            out = np.clip(out.astype(np.float32), 0.0, 1.0)
            s = float(np.sum(out))
            return out / s if s > 1e-6 else np.array([1.0, 0.0, 0.0], dtype=np.float32)

        assert self._pesos_np is not None
        p = self._pesos_np
        x = resumir_ventana(matriz_ventana)
        x_n = (x - p["scaler_mean"]) / p["scaler_std"]
        h1 = np.maximum(0.0, x_n @ p["w1"] + p["b1"])
        h2 = np.maximum(0.0, h1 @ p["w2"] + p["b2"])
        logits = h2 @ p["w3"] + p["b3"]
        return _softmax(logits).astype(np.float32)


class ClasificadorTiempoReal:
    """Mantiene buffer temporal, autocalibración de línea base, suavizado EMA y localización."""

    def __init__(
        self,
        motor: MotorInferencia,
        calibracion_seg: int = 20,
        usar_baseline_modelo: bool = False,
        ema_alpha: float = 0.55,
        pos_a_m: float | None = None,
        pos_b_m: float | None = None,
        longitud_m: float | None = None,
        alpha_atenuacion: float | None = None,
        offset_m: float | None = None,
    ) -> None:
        self.motor = motor
        self.calibracion_seg = 0 if usar_baseline_modelo else max(0, calibracion_seg)
        self.ema_alpha = ema_alpha
        self.base: LineaBase = motor.linea_base_modelo
        self._muestras_calibracion: list[MuestraSegundo] = []
        self._calibrado = self.calibracion_seg == 0

        self._historial_muestras: deque[MuestraSegundo] = deque(maxlen=max(motor.ventana_seg, 12))
        self._historial_vectores: deque[np.ndarray] = deque(maxlen=motor.ventana_seg)
        self._historial_presiones: deque[float] = deque(maxlen=DELTA_PRESION_PASOS + 2)
        self._proba_ema: np.ndarray | None = None

        g = motor.geometria
        self.pos_a_m = g.get("pos_a_m", 1.0) if pos_a_m is None else pos_a_m
        self.pos_b_m = g.get("pos_b_m", 2.0) if pos_b_m is None else pos_b_m
        self.longitud_m = g.get("longitud_m", 4.0) if longitud_m is None else longitud_m
        self.alpha_atenuacion = g.get("alpha_atenuacion", 1.2) if alpha_atenuacion is None else alpha_atenuacion
        self.offset_m = g.get("offset_m", 0.0) if offset_m is None else offset_m

    def procesar(self, muestra: MuestraSegundo) -> dict[str, Any] | None:
        """Procesa un par sincronizado A+B (~1 Hz) y devuelve payload listo para `hydrosense/pi/deteccion`."""
        p_actual = muestra.presion_kpa
        if p_actual is not None and math.isfinite(p_actual):
            self._historial_presiones.append(p_actual)
        elif self._historial_presiones:
            p_actual = self._historial_presiones[-1]

        m_sync = MuestraSegundo(
            ts_ms=muestra.ts_ms,
            a_rms=muestra.a_rms,
            a_b1=muestra.a_b1,
            a_b2=muestra.a_b2,
            a_b3=muestra.a_b3,
            b_rms=muestra.b_rms,
            b_b1=muestra.b_b1,
            b_b2=muestra.b_b2,
            b_b3=muestra.b_b3,
            presion_kpa=p_actual,
            etiqueta=muestra.etiqueta,
        )

        # Autocalibración inicial opcional en arranque
        if not self._calibrado:
            self._muestras_calibracion.append(m_sync)
            if len(self._muestras_calibracion) >= self.calibracion_seg:
                self.base = calcular_linea_base(self._muestras_calibracion, presion_default=self.base.presion_kpa)
                self._calibrado = True
                print(
                    f"[IA] Línea base autocalibrada ({self.calibracion_seg} s): "
                    f"A={self.base.a_rms:.2f}, B={self.base.b_rms:.2f}, P={self.base.presion_kpa:.2f} kPa",
                    flush=True,
                )
            return None

        p_prev = self._historial_presiones[0] if len(self._historial_presiones) >= 3 else p_actual
        vec = extraer_vector_segundo(m_sync, self.base, p_prev)
        self._historial_muestras.append(m_sync)
        self._historial_vectores.append(vec)

        if len(self._historial_vectores) < self.motor.ventana_seg:
            return None

        mat = np.stack(list(self._historial_vectores), axis=0)
        proba = self.motor.predecir_proba(mat)
        if self._proba_ema is None:
            self._proba_ema = proba
        else:
            self._proba_ema = self.ema_alpha * proba + (1.0 - self.ema_alpha) * self._proba_ema

        idx = int(np.argmax(self._proba_ema))
        clase = CLASES[idx]
        confianza = round(float(self._proba_ema[idx]), 4)

        pinza, pos_m, zona = estimar_pinza_y_posicion(
            list(self._historial_muestras)[-self.motor.ventana_seg :],
            self.base,
            pos_a_m=self.pos_a_m,
            pos_b_m=self.pos_b_m,
            longitud_m=self.longitud_m,
            alpha_atenuacion=self.alpha_atenuacion,
            offset_m=self.offset_m,
        )

        payload: dict[str, Any] = {
            "ts": int(m_sync.ts_ms),
            "pinza": pinza,
            "clase": clase,
            "confianza": confianza,
            "version_modelo": self.motor.version,
            "posicion_estimada_m": pos_m if clase == "fuga" else None,
        }
        return payload


def _simular_csv(args: argparse.Namespace, motor: MotorInferencia) -> int:
    from preparar_datos import cargar_sesiones

    aud = cargar_sesiones(args.simular_csv, recorte_seg=0)
    print(f"=== SIMULACIÓN EN VIVO DESDE CSV (backend={motor.backend}, modelo={motor.version}) ===")
    for s in aud.sesiones:
        clf = ClasificadorTiempoReal(
            motor,
            usar_baseline_modelo=True,
            pos_a_m=args.pos_a,
            pos_b_m=args.pos_b,
            longitud_m=args.longitud,
            alpha_atenuacion=args.alpha,
            offset_m=args.offset_m,
        )
        conteos = {"normal": 0, "fuga": 0, "ruido_externo": 0}
        posiciones: list[float] = []
        racha_fuga = 0
        alerta_disparada_en: int | None = None

        for i, m in enumerate(s.muestras):
            res = clf.procesar(m)
            if res is None:
                continue
            conteos[res["clase"]] += 1
            if res["clase"] == "fuga":
                racha_fuga += 1
                if res["posicion_estimada_m"] is not None:
                    posiciones.append(float(res["posicion_estimada_m"]))
                if racha_fuga >= 4 and alerta_disparada_en is None:
                    alerta_disparada_en = i
            else:
                racha_fuga = 0

        pos_txt = f"~{np.median(posiciones):.2f} m" if posiciones else "—"
        alerta_txt = f"sí (a los {alerta_disparada_en} s)" if alerta_disparada_en is not None else "no"
        print(
            f"  {s.id_sesion:<34} real={CLASES[s.etiqueta]:<13} | "
            f"pred: norm={conteos['normal']:>3} fuga={conteos['fuga']:>3} ruido={conteos['ruido_externo']:>3} | "
            f"pos={pos_txt:<8} | alerta>=4s: {alerta_txt}"
        )
    return 0


def _ejecutar_mqtt(args: argparse.Namespace, motor: MotorInferencia) -> int:
    try:
        import paho.mqtt.client as mqtt
    except ImportError:
        print(
            "ERROR: Falta `paho-mqtt`. Instálalo con:\n"
            "  pip install paho-mqtt\n"
            "  (o en Raspberry Pi: sudo apt install python3-paho-mqtt python3-numpy)",
            file=sys.stderr,
        )
        return 1

    clf = ClasificadorTiempoReal(
        motor,
        calibracion_seg=args.calibracion_seg,
        usar_baseline_modelo=args.usar_baseline_modelo,
        pos_a_m=args.pos_a,
        pos_b_m=args.pos_b,
        longitud_m=args.longitud,
        alpha_atenuacion=args.alpha,
        offset_m=args.offset_m,
    )

    pendientes_vib: dict[str, tuple[int, float, float, float, float]] = {}
    ultima_presion: tuple[int, float] | None = None
    ultimo_ts_emitido = 0

    def al_conectar(client: Any, _userdata: Any, _flags: Any, rc: Any, _props: Any = None) -> None:
        print(f"[IA] Conectado a MQTT {args.mqtt_host}:{args.mqtt_port} (rc={rc}, backend={motor.backend})", flush=True)
        client.subscribe(f"hydrosense/{args.nodo}/vibracion", qos=1)
        client.subscribe(f"hydrosense/{args.nodo}/proceso", qos=1)

    def al_recibir(client: Any, _userdata: Any, msg: Any) -> None:
        nonlocal ultima_presion, ultimo_ts_emitido
        try:
            datos = json.loads(msg.payload.decode("utf-8"))
        except Exception:
            return

        if msg.topic.endswith("/proceso"):
            if datos.get("q_presion") == "ok" and datos.get("presion_kpa") is not None:
                ultima_presion = (int(datos["ts"]), float(datos["presion_kpa"]))
            return

        if not msg.topic.endswith("/vibracion"):
            return
        if datos.get("q") != "ok":
            return
        pinza = str(datos.get("pinza", "")).upper()
        if pinza not in ("A", "B"):
            return

        ts_ms = int(datos["ts"])
        pendientes_vib[pinza] = (
            ts_ms,
            float(datos["rms"]),
            float(datos["b1"]),
            float(datos["b2"]),
            float(datos["b3"]),
        )
        if "A" not in pendientes_vib or "B" not in pendientes_vib:
            return

        a = pendientes_vib["A"]
        b = pendientes_vib["B"]
        if abs(a[0] - b[0]) > 1500:
            return

        ts_par = max(a[0], b[0])
        if ts_par <= ultimo_ts_emitido:
            return
        ultimo_ts_emitido = ts_par
        pendientes_vib.clear()

        p_val = None
        if ultima_presion is not None and abs(ts_par - ultima_presion[0]) <= 5000:
            p_val = ultima_presion[1]

        muestra = MuestraSegundo(
            ts_ms=ts_par,
            a_rms=a[1],
            a_b1=a[2],
            a_b2=a[3],
            a_b3=a[4],
            b_rms=b[1],
            b_b1=b[2],
            b_b2=b[3],
            b_b3=b[4],
            presion_kpa=p_val,
        )
        resultado = clf.procesar(muestra)
        if resultado is None:
            return

        client.publish("hydrosense/pi/deteccion", json.dumps(resultado), qos=1)
        if args.verbose or resultado["clase"] != "normal":
            pos_s = f" pos={resultado['posicion_estimada_m']}m" if resultado["posicion_estimada_m"] is not None else ""
            print(
                f"[IA] clase={resultado['clase']:<13} conf={resultado['confianza']:.2f} "
                f"pinza={resultado['pinza']}{pos_s} (A={muestra.a_rms:.1f}, B={muestra.b_rms:.1f}, "
                f"P={muestra.presion_kpa if muestra.presion_kpa is not None else 'N/A'})",
                flush=True,
            )

    if hasattr(mqtt, "CallbackAPIVersion"):
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"hydrosense-ia-{os.getpid()}")
    else:
        client = mqtt.Client(client_id=f"hydrosense-ia-{os.getpid()}")

    client.on_connect = al_conectar
    client.on_message = al_recibir
    client.reconnect_delay_set(min_delay=1, max_delay=10)

    corriendo = True

    def detener(_sig: int, _frame: Any) -> None:
        nonlocal corriendo
        corriendo = False
        client.disconnect()

    signal.signal(signal.SIGINT, detener)
    signal.signal(signal.SIGTERM, detener)

    print(
        f"[IA] Iniciando servicio HydroSense IA ({motor.version}, backend={motor.backend}) -> "
        f"{args.mqtt_host}:{args.mqtt_port}",
        flush=True,
    )
    client.connect_async(args.mqtt_host, args.mqtt_port, keepalive=30)
    client.loop_start()
    try:
        while corriendo:
            time.sleep(0.5)
    finally:
        client.loop_stop()
        client.disconnect()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Daemon MQTT de inferencia en tiempo real HydroSense IA.")
    parser.add_argument("--modelo", default=str(Path(__file__).parent / "modelos"), help="Carpeta con modelo_hydrosense.npz y modelo_meta.json")
    parser.add_argument("--mqtt-host", default=os.getenv("MQTT_HOST", "127.0.0.1"), help="Host del broker Mosquitto")
    parser.add_argument("--mqtt-port", type=int, default=int(os.getenv("MQTT_PORT", "1883")), help="Puerto MQTT")
    parser.add_argument("--nodo", default=os.getenv("NODO_ACQ", "acq01"), help="ID del nodo de adquisición")
    parser.add_argument("--calibracion-seg", type=int, default=20, help="Segundos iniciales en reposo para autocalibrar baseline (default: 20)")
    parser.add_argument("--usar-baseline-modelo", action="store_true", help="Usa la línea base guardada al entrenar sin esperar autocalibración")
    parser.add_argument("--coral", action="store_true", help="Intenta acelerar con delegado Google Coral Edge TPU si hay .tflite")
    parser.add_argument("--pos-a", type=float, default=None, help="Override posición Pinza A (m)")
    parser.add_argument("--pos-b", type=float, default=None, help="Override posición Pinza B (m)")
    parser.add_argument("--longitud", type=float, default=None, help="Override longitud tubería (m)")
    parser.add_argument("--alpha", type=float, default=None, help="Override factor de atenuación PVC")
    parser.add_argument("--offset-m", type=float, default=None, help="Override ajuste fino de posición (m)")
    parser.add_argument("--verbose", action="store_true", help="Imprime también cada segundo clasificado como normal")
    parser.add_argument("--simular-csv", nargs="+", default=None, help="Modo offline: evalúa CSVs como si llegaran en vivo sin MQTT")
    args = parser.parse_args()

    motor = MotorInferencia(Path(args.modelo), usar_coral=args.coral)
    if args.simular_csv:
        return _simular_csv(args, motor)
    return _ejecutar_mqtt(args, motor)


if __name__ == "__main__":
    raise SystemExit(main())
