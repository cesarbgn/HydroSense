"""Entrenamiento y evaluación del clasificador HydroSense (normal / fuga / ruido_externo).

Características clave:
- Funciona directo con solo NumPy (Windows Python 3.13 y Raspberry Pi 4 sin dependencias pesadas).
- Usa partición temporal por bloques contiguos (evita fuga de datos entre ventanas solapadas).
- Soporta `--augment-swap` (intercambio simétrico A <-> B) para detectar fugas cerca de A o de B.
- Exporta `modelo_hydrosense.npz` + `modelo_meta.json`, y opcionalmente `--export-tflite`
  (cuantizado int8 listo para Google Coral Edge TPU) si TensorFlow está instalado.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys

import numpy as np

from features import (
    CLASES,
    VENTANA_SEG_DEFAULT,
    LineaBase,
    construir_ventanas_sesion,
    nombres_features_ventana,
)
from preparar_datos import SesionLimpia, cargar_sesiones, imprimir_auditoria


def _softmax(logits: np.ndarray) -> np.ndarray:
    z = logits - np.max(logits, axis=1, keepdims=True)
    e = np.exp(z)
    return e / np.sum(e, axis=1, keepdims=True)


class RedClasificadoraNP:
    """Red neuronal compacta (D -> H1 -> H2 -> 3) en NumPy puro con Adam + L2 + balanceo de clases."""

    def __init__(self, n_in: int, h1: int = 32, h2: int = 16, n_out: int = 3, seed: int = 42) -> None:
        rng = np.random.default_rng(seed)
        self.w1 = (rng.standard_normal((n_in, h1)) * np.sqrt(2.0 / n_in)).astype(np.float32)
        self.b1 = np.zeros((h1,), dtype=np.float32)
        self.w2 = (rng.standard_normal((h1, h2)) * np.sqrt(2.0 / h1)).astype(np.float32)
        self.b2 = np.zeros((h2,), dtype=np.float32)
        self.w3 = (rng.standard_normal((h2, n_out)) * np.sqrt(1.0 / h2)).astype(np.float32)
        self.b3 = np.zeros((n_out,), dtype=np.float32)

    def _params(self) -> list[np.ndarray]:
        return [self.w1, self.b1, self.w2, self.b2, self.w3, self.b3]

    def _copiar_pesos(self) -> list[np.ndarray]:
        return [p.copy() for p in self._params()]

    def _cargar_pesos(self, pesos: list[np.ndarray]) -> None:
        self.w1, self.b1, self.w2, self.b2, self.w3, self.b3 = [p.copy() for p in pesos]

    def predecir_proba(self, x: np.ndarray) -> np.ndarray:
        h1 = np.maximum(0.0, x @ self.w1 + self.b1)
        h2 = np.maximum(0.0, h1 @ self.w2 + self.b2)
        logits = h2 @ self.w3 + self.b3
        return _softmax(logits)

    def ajustar(
        self,
        x_train: np.ndarray,
        y_train: np.ndarray,
        x_val: np.ndarray,
        y_val: np.ndarray,
        epocas: int = 180,
        lr: float = 3e-3,
        l2: float = 1e-3,
        batch_size: int = 32,
        paciencia: int = 25,
        seed: int = 42,
    ) -> dict[str, float]:
        rng = np.random.default_rng(seed)
        n = x_train.shape[0]
        n_clases = self.b3.shape[0]

        # Pesos inversos a la frecuencia solo sobre clases presentes
        conteos = np.bincount(y_train, minlength=n_clases).astype(np.float32)
        clases_presentes = np.where(conteos > 0)[0]
        pesos_clase = np.zeros((n_clases,), dtype=np.float32)
        for c in clases_presentes:
            pesos_clase[c] = float(n) / (len(clases_presentes) * float(conteos[c]))

        m_opt = [np.zeros_like(p) for p in self._params()]
        v_opt = [np.zeros_like(p) for p in self._params()]
        beta1, beta2, eps = 0.9, 0.999, 1e-8
        paso = 0

        mejor_val_loss = float("inf")
        mejor_pesos = self._copiar_pesos()
        sin_mejora = 0

        for _ in range(epocas):
            orden = rng.permutation(n)
            for ini in range(0, n, batch_size):
                idx = orden[ini : ini + batch_size]
                xb = x_train[idx]
                yb = y_train[idx]
                wb = pesos_clase[yb]
                norm_w = float(np.sum(wb)) + 1e-8

                # Forward
                z1 = xb @ self.w1 + self.b1
                a1 = np.maximum(0.0, z1)
                z2 = a1 @ self.w2 + self.b2
                a2 = np.maximum(0.0, z2)
                logits = a2 @ self.w3 + self.b3
                probs = _softmax(logits)

                # Backward (cross-entropy ponderada + L2)
                dlogits = probs.copy()
                dlogits[np.arange(len(yb)), yb] -= 1.0
                dlogits *= (wb[:, None] / norm_w)

                gw3 = a2.T @ dlogits + l2 * self.w3
                gb3 = np.sum(dlogits, axis=0)

                da2 = dlogits @ self.w3.T
                dz2 = da2 * (z2 > 0.0)
                gw2 = a1.T @ dz2 + l2 * self.w2
                gb2 = np.sum(dz2, axis=0)

                da1 = dz2 @ self.w2.T
                dz1 = da1 * (z1 > 0.0)
                gw1 = xb.T @ dz1 + l2 * self.w1
                gb1 = np.sum(dz1, axis=0)

                grads = [gw1, gb1, gw2, gb2, gw3, gb3]
                paso += 1
                params = self._params()
                for i, (p, g) in enumerate(zip(params, grads)):
                    m_opt[i] = beta1 * m_opt[i] + (1.0 - beta1) * g
                    v_opt[i] = beta2 * v_opt[i] + (1.0 - beta2) * (g * g)
                    m_hat = m_opt[i] / (1.0 - beta1**paso)
                    v_hat = v_opt[i] / (1.0 - beta2**paso)
                    p -= lr * m_hat / (np.sqrt(v_hat) + eps)

            # Evaluación en validación
            if x_val.shape[0] > 0:
                pv = self.predecir_proba(x_val)
                p_true = np.clip(pv[np.arange(len(y_val)), y_val], 1e-7, 1.0)
                w_val = pesos_clase[y_val]
                val_loss = float(np.sum(-np.log(p_true) * w_val) / (np.sum(w_val) + 1e-8))
                if val_loss < mejor_val_loss - 1e-4:
                    mejor_val_loss = val_loss
                    mejor_pesos = self._copiar_pesos()
                    sin_mejora = 0
                else:
                    sin_mejora += 1
                    if sin_mejora >= paciencia:
                        break

        if x_val.shape[0] > 0:
            self._cargar_pesos(mejor_pesos)

        return {"mejor_val_loss": round(mejor_val_loss, 5)}


def _dividir_por_bloques_temporales(
    sesiones: list[SesionLimpia],
    base: LineaBase,
    ventana_seg: int,
    fraccion_val: float,
    augment_swap: bool,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Divide CADA sesión por bloques contiguos (primero train, hueco = ventana, luego val).

    Así las ventanas de validación nunca comparten segundos con las de entrenamiento.
    """
    x_tr_list, x_tr_seq_list, y_tr_list = [], [], []
    x_va_list, x_va_seq_list, y_va_list = [], [], []

    for s in sesiones:
        n = len(s.muestras)
        if n < ventana_seg + 2:
            continue

        # Dejar al menos `ventana_seg` muestras en val cuando alcance
        n_val = max(ventana_seg, int(round(n * fraccion_val)))
        corte = n - n_val
        if corte < ventana_seg + 2:
            # Sesión muy corta: toda va a train
            muestras_tr = s.muestras
            muestras_va = []
        else:
            # Dejar 1 paso de margen entre train y val para cero solapamiento
            muestras_tr = s.muestras[: max(ventana_seg, corte - 1)]
            muestras_va = s.muestras[corte:]

        xr, xs, yr = construir_ventanas_sesion(muestras_tr, base, ventana_seg)
        if xr.shape[0] > 0:
            x_tr_list.append(xr)
            x_tr_seq_list.append(xs)
            y_tr_list.append(yr)
            if augment_swap:
                muestras_swap = [m.intercambiar_pinzas() for m in muestras_tr]
                xr_s, xs_s, yr_s = construir_ventanas_sesion(muestras_swap, base.intercambiar_pinzas(), ventana_seg)
                if xr_s.shape[0] > 0:
                    x_tr_list.append(xr_s)
                    x_tr_seq_list.append(xs_s)
                    y_tr_list.append(yr_s)

        if muestras_va:
            xv, xvs, yv = construir_ventanas_sesion(muestras_va, base, ventana_seg)
            if xv.shape[0] > 0:
                x_va_list.append(xv)
                x_va_seq_list.append(xvs)
                y_va_list.append(yv)

    if not x_tr_list:
        raise ValueError("No se pudieron construir suficientes ventanas de entrenamiento.")

    x_tr = np.concatenate(x_tr_list, axis=0)
    x_tr_seq = np.concatenate(x_tr_seq_list, axis=0)
    y_tr = np.concatenate(y_tr_list, axis=0)

    if x_va_list:
        x_va = np.concatenate(x_va_list, axis=0)
        x_va_seq = np.concatenate(x_va_seq_list, axis=0)
        y_va = np.concatenate(y_va_list, axis=0)
    else:
        x_va = np.empty((0, x_tr.shape[1]), dtype=np.float32)
        x_va_seq = np.empty((0, x_tr_seq.shape[1], x_tr_seq.shape[2]), dtype=np.float32)
        y_va = np.empty((0,), dtype=np.int64)

    return x_tr, x_tr_seq, y_tr, x_va, x_va_seq, y_va


def evaluar_predicciones(y_true: np.ndarray, y_pred: np.ndarray) -> dict[str, object]:
    n_clases = len(CLASES)
    cm = np.zeros((n_clases, n_clases), dtype=int)
    for yt, yp in zip(y_true, y_pred):
        cm[int(yt), int(yp)] += 1

    acc = float(np.mean(y_true == y_pred)) if len(y_true) else 0.0
    por_clase: dict[str, dict[str, float | int]] = {}
    f1s: list[float] = []
    for i, nombre in enumerate(CLASES):
        soporte = int(np.sum(cm[i, :]))
        if soporte == 0:
            continue
        tp = int(cm[i, i])
        fp = int(np.sum(cm[:, i]) - tp)
        fn = soporte - tp
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        f1s.append(f1)
        por_clase[nombre] = {
            "soporte": soporte,
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
        }

    return {
        "n_muestras": int(len(y_true)),
        "accuracy": round(acc, 4),
        "macro_f1": round(float(np.mean(f1s)) if f1s else 0.0, 4),
        "por_clase": por_clase,
        "matriz_confusion": cm.tolist(),
    }


def _exportar_tflite_opcional(
    x_tr_seq: np.ndarray,
    y_tr: np.ndarray,
    x_va_seq: np.ndarray,
    y_va: np.ndarray,
    ruta_salida: Path,
) -> bool:
    """Si TensorFlow está instalado, entrena un Conv1D compatible con Coral TPU y lo exporta a int8 .tflite."""
    try:
        import tensorflow as tf
    except ImportError:
        print("AVISO: TensorFlow no está instalado en este Python; se omite exportación .tflite (el modelo .npz funciona igual).")
        return False

    print("\nEntrenando modelo Conv1D equivalente para TFLite / Coral Edge TPU...")
    # Estandarización por canal en secuencia (N, T, F)
    media = np.mean(x_tr_seq, axis=(0, 1), keepdims=True)
    desv = np.std(x_tr_seq, axis=(0, 1), keepdims=True) + 1e-6
    xtr_n = ((x_tr_seq - media) / desv).astype(np.float32)
    xva_n = ((x_va_seq - media) / desv).astype(np.float32) if x_va_seq.shape[0] else None

    _, t_pasos, n_feat = xtr_n.shape
    model = tf.keras.Sequential(
        [
            tf.keras.layers.Input(shape=(t_pasos, n_feat)),
            tf.keras.layers.Conv1D(24, kernel_size=3, activation="relu", padding="same"),
            tf.keras.layers.SeparableConv1D(32, kernel_size=3, activation="relu", padding="same"),
            tf.keras.layers.GlobalAveragePooling1D(),
            tf.keras.layers.Dense(16, activation="relu"),
            tf.keras.layers.Dense(len(CLASES), activation="softmax"),
        ]
    )
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    callbacks = [tf.keras.callbacks.EarlyStopping(patience=12, restore_best_weights=True)]
    if xva_n is not None and len(y_va):
        model.fit(xtr_n, y_tr, validation_data=(xva_n, y_va), epochs=80, batch_size=32, verbose=0, callbacks=callbacks)
    else:
        model.fit(xtr_n, y_tr, epochs=60, batch_size=32, verbose=0)

    def rep_gen():
        for i in range(min(200, len(xtr_n))):
            yield [xtr_n[i : i + 1]]

    converter = tf.lite.TFLiteConverter.from_keras_model(model)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    converter.representative_dataset = rep_gen
    converter.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
    converter.inference_input_type = tf.int8
    converter.inference_output_type = tf.int8
    tflite_bytes = converter.convert()
    ruta_salida.write_bytes(tflite_bytes)
    np.savez(
        ruta_salida.with_suffix(".seq_scaler.npz"),
        media=media.squeeze().astype(np.float32),
        desv=desv.squeeze().astype(np.float32),
    )
    print(f"Modelo TFLite int8 guardado en: {ruta_salida} ({len(tflite_bytes)} bytes)")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Entrena el clasificador de fugas HydroSense desde CSV exportados.")
    parser.add_argument("entradas", nargs="+", help="Carpetas o archivos CSV (vibración + presión)")
    parser.add_argument("--salida", default=str(Path(__file__).parent / "modelos"), help="Carpeta donde guardar el modelo")
    parser.add_argument("--version", default="v1.0", help="Etiqueta de versión enviada en hydrosense/pi/deteccion")
    parser.add_argument("--ventana", type=int, default=VENTANA_SEG_DEFAULT, help="Tamaño de ventana deslizante en segundos (default: 6)")
    parser.add_argument("--recorte-seg", type=int, default=5, help="Segundos recortados al inicio/fin de cada sesión (default: 5)")
    parser.add_argument("--val-frac", type=float, default=0.25, help="Fracción final de cada sesión reservada para validación (default: 0.25)")
    parser.add_argument("--no-augment-swap", action="store_true", help="Desactiva aumento simétrico Pinza A <-> Pinza B")
    parser.add_argument("--epocas", type=int, default=200, help="Máximo de épocas de entrenamiento (default: 200)")
    parser.add_argument("--pos-a", type=float, default=1.0, help="Posición real de Pinza A en metros (default: 1.0)")
    parser.add_argument("--pos-b", type=float, default=2.0, help="Posición real de Pinza B en metros (default: 2.0)")
    parser.add_argument("--longitud", type=float, default=4.0, help="Longitud total de la tubería en metros (default: 4.0)")
    parser.add_argument("--alpha", type=float, default=1.2, help="Factor de atenuación PVC para estimación de posición (default: 1.2)")
    parser.add_argument("--export-tflite", action="store_true", help="También exporta Conv1D cuantizado int8 .tflite (requiere TensorFlow)")
    args = parser.parse_args()

    aud = cargar_sesiones(args.entradas, recorte_seg=args.recorte_seg)
    imprimir_auditoria(aud)

    augment_swap = not args.no_augment_swap
    x_tr, x_tr_seq, y_tr, x_va, x_va_seq, y_va = _dividir_por_bloques_temporales(
        aud.sesiones,
        aud.linea_base,
        ventana_seg=args.ventana,
        fraccion_val=args.val_frac,
        augment_swap=augment_swap,
    )

    clases_unicas = sorted({int(c) for c in np.concatenate([y_tr, y_va])})
    if len(clases_unicas) < 2:
        print("ERROR: Se necesitan al menos 2 clases distintas (ej. normal=0 y fuga=1) para entrenar.", file=sys.stderr)
        return 1

    # Estandarización (fit SOLO en train)
    scaler_mean = np.mean(x_tr, axis=0).astype(np.float32)
    scaler_std = (np.std(x_tr, axis=0) + 1e-6).astype(np.float32)
    x_tr_n = (x_tr - scaler_mean) / scaler_std
    x_va_n = (x_va - scaler_mean) / scaler_std if x_va.shape[0] else x_va

    print(
        f"\n=== ENTRENANDO MODELO ({args.version}) ===\n"
        f"Ventanas train: {len(y_tr)} (augment_swap={'ON' if augment_swap else 'OFF'}) | "
        f"Ventanas val (bloques futuros sin solape): {len(y_va)} | Features: {x_tr.shape[1]}"
    )

    red = RedClasificadoraNP(n_in=x_tr_n.shape[1], h1=32, h2=16, n_out=len(CLASES), seed=42)
    hist = red.ajustar(x_tr_n, y_tr, x_va_n, y_va, epocas=args.epocas)

    pred_tr = np.argmax(red.predecir_proba(x_tr_n), axis=1)
    met_tr = evaluar_predicciones(y_tr, pred_tr)
    met_va = evaluar_predicciones(y_va, np.argmax(red.predecir_proba(x_va_n), axis=1)) if len(y_va) else None

    print(f"Train -> Accuracy: {met_tr['accuracy']*100:.2f}% | Macro-F1: {met_tr['macro_f1']*100:.2f}%")
    if met_va is not None:
        print(f"Val   -> Accuracy: {met_va['accuracy']*100:.2f}% | Macro-F1: {met_va['macro_f1']*100:.2f}%")
        print("Métricas por clase (validación):")
        for nombre, d in met_va["por_clase"].items():
            print(
                f"  - {nombre:<14}: precision={d['precision']*100:5.1f}%  recall={d['recall']*100:5.1f}%  "
                f"f1={d['f1']*100:5.1f}%  (n={d['soporte']})"
            )
        print("Matriz de confusión [filas=real, cols=predicción] (0=normal, 1=fuga, 2=ruido_externo):")
        for fila in met_va["matriz_confusion"]:
            print("  ", fila)

    carpeta = Path(args.salida)
    carpeta.mkdir(parents=True, exist_ok=True)
    ruta_npz = carpeta / "modelo_hydrosense.npz"
    ruta_meta = carpeta / "modelo_meta.json"

    np.savez(
        ruta_npz,
        w1=red.w1,
        b1=red.b1,
        w2=red.w2,
        b2=red.b2,
        w3=red.w3,
        b3=red.b3,
        scaler_mean=scaler_mean,
        scaler_std=scaler_std,
    )

    tflite_ok = False
    if args.export_tflite:
        tflite_ok = _exportar_tflite_opcional(x_tr_seq, y_tr, x_va_seq, y_va, carpeta / "modelo_hydrosense.tflite")

    meta = {
        "version_modelo": args.version,
        "entrenado_en": datetime.now(timezone.utc).isoformat(),
        "clases": list(CLASES),
        "clases_presentes": [CLASES[c] for c in clases_unicas],
        "ventana_seg": args.ventana,
        "augment_swap": augment_swap,
        "features": nombres_features_ventana(),
        "linea_base": aud.linea_base.a_dict(),
        "geometria": {
            "pos_a_m": args.pos_a,
            "pos_b_m": args.pos_b,
            "longitud_m": args.longitud,
            "alpha_atenuacion": args.alpha,
            "offset_m": 0.0,
        },
        "entrenamiento": hist,
        "metricas_train": met_tr,
        "metricas_val": met_va,
        "tflite_exportado": tflite_ok,
    }
    ruta_meta.write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"\nModelo guardado correctamente en:\n  - {ruta_npz}\n  - {ruta_meta}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
