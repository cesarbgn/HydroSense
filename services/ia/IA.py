"""Punto de entrada rápido de HydroSense IA.

Reemplaza el antiguo boceto con datos aleatorios y redirige al pipeline real
de entrenamiento (`entrenar.py`).

Uso:
  python IA.py <carpeta_o_csvs...> [opciones de entrenar.py]
"""

from entrenar import main

if __name__ == "__main__":
    raise SystemExit(main())
