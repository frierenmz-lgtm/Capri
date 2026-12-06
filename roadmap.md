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
- [ ] **Bloqueado por hallazgos técnicos:** integrar y validar en `main` la exportación JSON estructurada de conversaciones (issue #3). El PR #7 sigue abierto contra `main`; su último commit publicado es `d1713cff`, que añade la redacción de `oobCode`/`oob_code` y variantes con regresiones, además de las mejoras previas de normalización y familias de parámetros; conserva `q`, `page`, `lang`, `utm_source`, `country_code` y otros parámetros inocuos. ZERO reportó que la suite de exportación pasó 29/29; el total global de `npm test` no está confirmado. GitHub muestra únicamente checks de Vercel, ambos exitosos; la vista previa fue automática. El resultado 29/29 es reportado, no un check de CI. ORION encontró nuevos bloqueos: `otp`, `one_time_code` y `one_time_passcode` aún pasan sin redacción y podrían exponer códigos de un solo uso; además falta una regla general para credenciales incrustadas en rutas. ZERO está corrigiendo alias y el manejo seguro de credenciales en rutas antes de una nueva revisión de ORION. Aunque Vercel esté verde, el PR no está listo: no declararlo integrado ni desplegado. No hubo merge ni despliegue manual.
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

El PR #9 sigue abierto y no se ha hecho merge. GitHub lo marca `CLEAN` y `MERGEABLE` (no `UNSTABLE`); sus checks visibles de Vercel están exitosos.

## Verificación local de este commit

- `npm test`: pasó; 32 archivos de prueba, 262 pruebas aprobadas y 2 omitidas. La parte de seguridad también compiló la aplicación y pasó sus 4 pruebas.
- `npm run lint`: no pasó; resultado registrado arriba.

## Alcance

Aplicación web conectada a servicios de IA en la nube. Android nativo, modelos locales y modo sin conexión quedan fuera del alcance actual.
