"""
title: OpenHands · Última revisión de Suite de Soporte
version: 1.0.0
description: Informe del README público, obtenido el 15 de diciembre de 2026. Consultarlo no ejecuta otro trabajo.
"""

REPORT = '**Revisión editorial local (sin generación de un modelo)**\n\n**Qué demuestra:** Línea Cero convierte notas de N1 en un borrador con aprobación humana; Radar L2 compara reglas de agrupación con datos ficticios. El 4/4 frente a 4/4 + 2 falsos positivos corresponde solo al escenario «VPN de una sede».\n\n**Mejoras por impacto**\n1. Bajo «Prueba», añade un recorrido de dos minutos: redactar y aprobar en Línea Cero, abrir Radar L2 en la misma pestaña y ver qué cambia al alternar reglas.\n2. Junto al resultado de «VPN de una sede», muestra una tabla de ambas reglas con sus cuatro aciertos y sus falsos positivos, enlazada al resultado del banco sintético.\n3. En «Operación y alcance», separa qué ejecuta el navegador, qué sugiere el Worker y qué sigue siendo experimental. Así se entiende qué sale del navegador y qué no.\n\n**No comprobado en esta revisión:** funcionamiento en vivo de las demos, Safari en iPhone físico y resultados con operadores reales.\n\n[README revisado](https://github.com/manu-alvarez/suite-soporte/blob/bd3e789614741d795bdf5e3ed8387ea84f3d8190/README.md)\n\nOpenHands SDK: lectura verificada en el VPS, 15/12/2026. Esto muestra el último informe; no ejecuta otra revisión.'

class Pipe:
    def pipe(self, body: dict, __user__: dict = None) -> str:
        if (__user__ or {}).get("role") != "admin":
            return "Disponible inicialmente para la cuenta administradora."
        if body.get("files") or body.get("tool_ids"):
            return "Esta entrada solo muestra el último informe y no procesa archivos ni herramientas."
        return REPORT
