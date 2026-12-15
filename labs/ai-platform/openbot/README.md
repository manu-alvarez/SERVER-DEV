# Smith y Harry para OpenBot

Plantillas para el importador nativo de OpenBot v0.89.0. El manifiesto declara dos perfiles, cada uno con sus instrucciones y archivos propios. No incluye conectores, cuentas, agentes automáticos, modelos fijados, memorias ni rutinas activas. No instala ni inicia OpenBot. No mezclar espacios personales ni otorgar acceso al VPS completo.

Empaquetar desde esta carpeta: `zip -qr OpenBot-Smith-Harry.zip openbot-import.json agents`. Una vez que el servidor OpenBot esté activo y cada persona haya vinculado su propia cuenta, importar el ZIP en su instancia solo si no existe un perfil equivalente. Si ya existe, revisar sus permisos e instrucciones y actualizar en lugar de duplicar.

Smith: workspace de ingeniería autorizado; Git, pruebas y escritura confinada. Harry: conectores de su dueño y operaciones externas autorizadas caso por caso o por regla expresa. Ningún agente recibe credenciales de otro usuario, el socket de Docker ni el sistema de archivos del VPS.
