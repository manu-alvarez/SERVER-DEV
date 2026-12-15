"""Reviewed editorial notes for the exact public README pinned in contract.py."""

REPORT = """**Revisión editorial local (sin generación de un modelo)**

**Qué demuestra:** Línea Cero convierte notas de N1 en un borrador con aprobación humana; Radar L2 compara reglas de agrupación con datos ficticios. El 4/4 frente a 4/4 + 2 falsos positivos corresponde solo al escenario «VPN de una sede».

**Mejoras por impacto**
1. Bajo «Prueba», añade un recorrido de dos minutos: redactar y aprobar en Línea Cero, abrir Radar L2 en la misma pestaña y ver qué cambia al alternar reglas.
2. Junto al resultado de «VPN de una sede», muestra una tabla de ambas reglas con sus cuatro aciertos y sus falsos positivos, enlazada al resultado del banco sintético.
3. En «Operación y alcance», separa qué ejecuta el navegador, qué sugiere el Worker y qué sigue siendo experimental. Así se entiende qué sale del navegador y qué no.

**No comprobado en esta revisión:** funcionamiento en vivo de las demos, Safari en iPhone físico y resultados con operadores reales."""
