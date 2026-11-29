# Servicio de IA HydroSense

Pipeline completo de limpieza, entrenamiento, inferencia en tiempo real por MQTT, estimación de posición de fuga y diagnóstico espectral `0–8 kHz`.

## Archivos principales

| Archivo | Qué hace |
|---|---|
| `features.py` | Ingeniería de características compartida (incluye energía fuera de `300–2000 Hz`, normalización contra línea base, `Δpresión` y estimador de posición `posicion_estimada_m`). |
| `preparar_datos.py` | Audita y limpia CSV exportados del dashboard (`0=normal`, `1=fuga`, `2=ruido_externo`), descarta `sin_senal` y recorta márgenes de borde. |
| `entrenar.py` | Entrena y evalúa el clasificador (partición temporal por bloques contiguos + aumento simétrico A↔B), guarda `modelos/modelo_hydrosense.npz` + `modelo_meta.json` y soporta `--export-tflite` (int8 para Coral TPU). |
| `inferencia.py` | Daemon MQTT para la Raspberry Pi: escucha `hydrosense/acq01/vibracion` y `proceso`, autocalibra línea base y publica `hydrosense/pi/deteccion` (con `posicion_estimada_m`). También tiene `--simular-csv` para pruebas offline. |
| `analizar_espectro_usb.py` | Diagnóstico rápido `0–8 kHz` conectando `acq01` por USB (`REC <seg>` a 16 kSPS) para ver en qué frecuencias vive la fuga y probar correlación cruzada GCC-PHAT. |

---

## 1. Entrenar con tus CSV exportados (Windows o Raspberry Pi)

Guarda tus pares `vibracion-*.csv` y `presion-*.csv` en una carpeta (por ejemplo `datos_lunes/`) y corre:

```bash
cd services/ia
python preparar_datos.py ./datos_lunes
python entrenar.py ./datos_lunes --version v1.0 --pos-a 1.0 --pos-b 2.0 --longitud 4.0
```

Probar offline como si llegara en tiempo real:

```bash
python inferencia.py --simular-csv ./datos_lunes
```

*(Si tienes TensorFlow instalado para exportar al Google Coral Edge TPU, agrega `--export-tflite` al comando de `entrenar.py`.)*

---

## 2. Correr inferencia en vivo en la Raspberry Pi 4

Instalar dependencias ligeras (en Debian/Raspberry Pi OS):

```bash
sudo apt update && sudo apt install -y python3-numpy python3-paho-mqtt
```

Probar manualmente en terminal:

```bash
cd ~/hydrosense/services/ia
python3 inferencia.py --modelo ./modelos --calibracion-seg 20 --verbose
```

Dejarlo automático al encender la Raspberry Pi (`systemd`):

```bash
sudo cp ~/hydrosense/services/ia/hydrosense-ia.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now hydrosense-ia
sudo journalctl -u hydrosense-ia -f
```

---

## 3. Diagnóstico de frecuencias `0–8 kHz` por USB (2 minutos al iniciar el lunes)

Conecta `acq01` por USB a tu laptop (cierra el Monitor Serie de Arduino primero) e instala `pyserial` (`pip install pyserial matplotlib numpy`):

```bash
# 1) Grabar 10 s normal (llave roja cerrada, bomba encendida)
python analizar_espectro_usb.py grabar --puerto COM5 --segundos 10 --salida normal_usb.npz

# 2) Abrir llave roja y grabar 10 s con fuga
python analizar_espectro_usb.py grabar --puerto COM5 --segundos 10 --salida fuga_usb.npz

# 3) Analizar 0–8 kHz y generar gráfica comparativa
python analizar_espectro_usb.py analizar --normal normal_usb.npz --fuga fuga_usb.npz --grafica espectro_0_8khz.png
```
