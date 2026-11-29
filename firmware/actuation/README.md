# Firmware ESP32 de actuación (`act01`)

Controla la **torreta RGB** (`verde`, `amarillo`, `rojo`), la **sirena / buzzer** (`encender`, `apagar`) y opcionalmente una **válvula** (`abrir`, `cerrar`) siguiendo el [contrato MQTT](../../docs/contrato_mqtt.md).

## Tópicos
- Publica estado retenido (y LWT `offline`): `hydrosense/act01/estado`
- Se suscribe a comandos del backend: `hydrosense/act01/cmd`
- Responde confirmaciones con timestamp sincronizado: `hydrosense/act01/ack`
- Se suscribe a sincronización local de hora: `hydrosense/tiempo`

## Pines por defecto (`config.h`)
- `PIN_RGB_R = 26`
- `PIN_RGB_G = 27`
- `PIN_RGB_B = 14`
- `PIN_SIRENA = 12`

## Comandos por Serial Monitor (`115200 baud`)
- `TEST`: activa uno por uno `GPIO12 → GPIO14 → GPIO27 → GPIO26` (2 s cada uno) para verificar el orden de los colores y del buzzer.
- `STAT`: muestra estado de Wi-Fi, MQTT, sincronización de reloj (`ntp`), torreta y sirena.
- `VERDE`, `AMARILLO`, `ROJO`, `SIRENA ON`, `SIRENA OFF`, `APAGAR`: prueba manual directa.
