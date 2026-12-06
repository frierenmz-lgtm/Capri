# Capri — roadmap

Estado contrastado con el código rastreado en `3c9b3d4`. `[x]` significa que la función existe en este commit; **no** confirma que esté desplegada ni que los servicios externos estén configurados.

## Implementado en el código de este commit

### Chat y conversaciones
- [x] Autenticación y rutas de chat por cuenta; las conversaciones y mensajes se guardan con reglas de propietario en Supabase.
- [x] Respuestas en streaming, edición de mensajes, regeneración de la última respuesta, fijar conversaciones e instrucciones personalizadas.
- [x] Selector de modelo por conversación y búsqueda web desde el chat.
- [x] Enlaces compartidos de solo lectura.

### Archivos, proyectos y estudio
- [x] Adjuntar imágenes y documentos compatibles; el código limita las imágenes a 4 por mensaje y 5 MiB cada una, y el texto extraído de documentos a 60.000 caracteres.
- [x] Proyectos con instrucciones y archivos como contexto de chat.
- [x] Modo estudio para generar cuestionarios a partir de archivos de proyecto o de un tema libre.

### Memoria y voz
- [x] Memoria persistente editable y eliminable, extracción automática configurable y recuperación léxica de recuerdos relevantes.
- [x] Dictado/transcripción y lectura de respuestas en voz alta, con límites de uso por cuenta.

### Integraciones y robustez
- [x] Herramientas MCP de solo lectura para listar, buscar y leer conversaciones; hay rutas y soporte OAuth en el código.
- [x] Validación de solicitudes y límites de tamaño, cancelación de solicitudes de chat, reintentos de llamadas a proveedores y límites de uso para chat, estudio y voz.
- [x] CSP con nonce por solicitud, registro de errores de servidor/navegador y service worker que conserva recursos estáticos, no páginas de navegación.

## Pendiente o por validar

### Trabajo aún no integrado en este commit
- [ ] Integrar y validar el refuerzo de propiedad de recursos relacionados de `0019_related_resource_ownership.sql` (issue #2). No está en `3c9b3d4`; no contarlo como implementado en `main`.
- [ ] Integrar y validar en `main` la exportación JSON estructurada de conversaciones (issue #3). El PR #7 sigue abierto contra `main`; el head publicado actual es `13021ac44017da447021f1bb8638bef70e675130` y no se ha integrado.
  - La exportación desde Ajustes incluye las conversaciones propias en JSON y conserva la exportación Markdown; el JSON incluye IDs, títulos, fechas, rol y texto, adjuntos por nombre/MIME y fuentes HTTP(S) filtradas.
  - El código filtra por la sesión autenticada, pagina resultados y aborta si falla una página. ORION también señaló posibles bypasses de los alias `verification_code`, `mfa_code`, `otp_code`, `verify_code`, `verifycode` y `email_otp` en query y rutas; no declarar resueltos esos hallazgos sin revisión del cambio correspondiente.
  - **Límite explícito:** un segmento de ruta opaco sin etiqueta ni patrón reconocible no se puede identificar con fiabilidad como secreto; la limitación debe seguir documentada y probada.
  - **Head público bloqueado por QA:** NANA reprodujo falsos positivos en `/api/code/lookup`, `/session/new` y `?password_policy=strong`; no existen pruebas de regresión para estos tres casos. Recomienda no aprobar `13021ac` todavía.
  - GitHub muestra aprobados `Vercel` y `Vercel Preview Comments` para `13021ac`, pero no hay check remoto de Vitest; build y headers no fueron revisados en esta QA. Los checks verdes no sustituyen estas verificaciones ni la aprobación de QA.
  - **Diff local de ZERO, no publicado y no aprobado:** en la primera versión, NANA comprobó la corrección de los tres falsos positivos, pero encontró códigos expuestos en `email_one_time_code`, `sms_one_time_code` y `phone_one_time_code` en query y fragmento, y en `/api/sms_one_time_code/123456`. ZERO compartió una segunda versión que, según reporta, añade esos alias y pruebas de query, fragmento y ruta, preservando los tres casos inocuos. NANA está revisando esa versión; todavía no hay aprobación, commit ni push.
  - **Pruebas del diff local:** NANA reportó para la primera versión 84/84 pruebas enfocadas de exportación y 346 aprobadas con 2 omitidas en la suite completa; ZERO reportó esos mismos conteos para la segunda, además de Prettier, ESLint y TypeScript aprobados localmente. No son checks remotos ni demuestran una corrección publicada del head `13021ac`. La descripción del PR #7 aún indica los conteos anteriores, 54 y 316.
  - El diff local, basado en `13021ac` y limitado a `conversation-export.ts` y sus pruebas, sigue en QA independiente. El head público permanece bloqueado: no aprobar el PR #7 hasta publicar la corrección y superar la revisión de NANA.
  - No se ha hecho merge ni despliegue en producción.
- [ ] Integrar y validar la expiración de enlaces compartidos de `0020_share_link_expiration.sql` (issue #5). El PR #8 está abierto contra `main`; el cambio no está en `3c9b3d4` y los enlaces compartidos de este commit no deben considerarse expirables ni la función desplegada.
- [ ] Decidir si los recordatorios y notificaciones push siguen en alcance: la migración `0011_reminders.sql` define tablas, pero en este commit no se encontraron la interfaz ni el proceso que los entrega.
- [ ] Añadir recuperación semántica/embeddings para la memoria, si se mantiene como objetivo; la recuperación actual es léxica.

### Calidad local del repositorio
- [ ] Corregir ESLint/Prettier. En esta revisión, `npm run lint` terminó con 772 errores y 19 avisos (771 errores aparecen como potencialmente corregibles automáticamente).
- [ ] Alinear y documentar la instalación reproducible: el repositorio rastrea `bun.lock`, mientras que el README indica `npm install`; esta revisión no hizo una instalación limpia desde el lockfile.
- [ ] Completar una revisión de accesibilidad y estados de carga/error en los flujos principales.

### Validaciones que requieren entorno externo o pruebas manuales
- [ ] Confirmar en el proyecto Supabase conectado qué migraciones `0000`–`0018` están aplicadas, y verificar políticas RLS, bucket y cuotas de almacenamiento. El repositorio contiene SQL; no permite determinar el estado remoto.
- [ ] Probar aislamiento con dos cuentas reales, incluidos los límites entre conversaciones, proyectos, archivos y enlaces compartidos.
- [ ] Probar en servicios reales el streaming, la cancelación, los límites y los errores del proveedor; las pruebas locales no acreditan el comportamiento con credenciales o cuotas de producción.
- [ ] Completar pruebas de extremo a extremo con archivos reales para imágenes, documentos y voz, y probar MCP/OAuth contra el despliegue conectado.
- [ ] Ejecutar regresión en producción y documentar despliegue, recuperación y mantenimiento.

## Estado del PR #9

El PR #9 sigue abierto contra `main` y no se ha hecho merge. Este roadmap distingue el head público bloqueado del PR #7 en `13021ac` del diff local de ZERO, también bloqueado por NANA y aún sin publicar.

## Verificación local de este commit

- `npm test`: pasó; 32 archivos de prueba, 262 pruebas aprobadas y 2 omitidas. La parte de seguridad también compiló la aplicación y pasó sus 4 pruebas.
- `npm run lint`: no pasó; resultado registrado arriba.

## Alcance

Aplicación web conectada a servicios de IA en la nube. Android nativo, modelos locales y modo sin conexión quedan fuera del alcance actual.
