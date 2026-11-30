# Pruebas y Métricas — CodeGuard AI

Actualizado: 2026-11-29

## Integración FastAPI

Después de `npm run check:all` e instalar `requirements.txt` en el entorno virtual, ejecuta `& .\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_fastapi_app.py"`. Las pruebas arrancan TypeScript con almacenamiento temporal y verifican la demo pública, la invitación sin GitHub, el acceso con una identidad OAuth simulada, el rechazo de cuentas ajenas y de escrituras de origen externo, la carga por lotes y el flujo simulación → SSE → informe. La prueba CLI se ejecuta con `node dist/src/cli.js --project ./examples/demo-project --dry-run`. Ambas usan el modo simulación de Gemini.

## 1. Diagnóstico real: por qué `Polihome-API` devolvió 0 hallazgos inicialmente

Al inspeccionar el reporte original [reports/server-runs/a1de6952-16cd-4158-a2ba-929665e2c498.json](file:///c:/Users/luise/Downloads/CodeGuard-Orquestador/reports/server-runs/a1de6952-16cd-4158-a2ba-929665e2c498.json) y los 120 archivos enviados al servidor:

1. **Presupuesto estrecho y truncamiento severo:** el límite de `16,000` caracteres (`3,200` por archivo) dejaba solo 5 archivos por agente y cortaba controladores grandes (`userController.js` de 103 KiB, `paymentController.js` de 90 KiB) en las primeras ~60 líneas.
2. **Ruido en la priorización de archivos:**
   - `architecture` recibió `README.md`, `audit/render/README.md` y `audit/evidence/http-routes-before.json` en lugar de controladores, rutas o modelos.
   - `security` recibió únicamente 5 archivos de `src/middlewares/` (capa defensiva) y 0 rutas o controladores (`src/routes/*`, `src/controllers/*`).
   - `quality` priorizó `tests/functional_security_suite.js` (un archivo de pruebas) porque la regex `/function/i` coincidía con `functional`, y el tope plano de tamaño (`Math.min(4, size/2000)`) empataba todos los archivos > 8 KiB ordenándolos alfabéticamente y ocultando `paymentController.js` y `userController.js`.
   - `testing` recibió 5 archivos de pruebas truncados en sus cabeceras y 0 archivos de producción.
3. **Lockfiles no excluidos:** `pnpm-lock.yaml` (101 KiB) entraba como archivo indexable.
4. **CBM no estaba instalado y su protocolo CLI cambió en v0.12.1:** el ejecutable no existía (`ENOENT`) y la versión oficial `v0.12.1` usa `codebase-memory-mcp cli --quiet --json <tool> '<json-args>'` con salida tabular en `list_projects` y nombre de proyecto derivado de la ruta completa, no `basename(root)`.
5. **Desfase de métricas navegador vs servidor:** el navegador descartaba 10,360 archivos antes de subir y el backend solo contaba los excluidos del directorio temporal ya filtrado (`0`).

## 2. Comparativa real CLI vs API y con/sin CBM (`examples/audit-demo`)

Todas las ejecuciones usaron `gemini-3.5-flash-lite` y las 4 skills originales sin modificar:

| Ejecución | Modo / Origen | CBM | Hallazgos | Por agente (arch / sec / qual / test) | Rechazados | Tokens (in / out / total) | Reporte |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CLI sin CBM | `examples/audit-demo` | No | **17** | 3 / 4 / 7 / 3 | 0 | 18,616 / 2,912 / **21,528** | `reports/audit-demo-no-cbm.json` |
| API HTTP upload | `POST /api/projects` → `/api/runs` | No | **18** | 4 / 4 / 7 / 3 | 0 | 18,728 / 3,007 / **21,735** | `reports/audit-demo-api.json` |
| CLI con CBM | `examples/audit-demo` | **Sí** (índice reutilizado, 5 archivos enlazados) | **18** | 4 / 5 / 6 / 3 | 0 | 22,452 / 3,226 / **25,678** | `reports/audit-demo-with-cbm.json` |

> **Observación honesta:** en proyectos pequeños (6 archivos) donde todo el código ya cabe en el prompt, añadir el resumen del grafo CBM incrementa los tokens de entrada (+3,836 tokens), aunque aportó contexto estructural adicional que permitió detectar 1 hallazgo extra en arquitectura y 1 en seguridad.

## 3. Comparativa real con/sin CBM en proyecto real (`Polihome-API`, 119 archivos elegibles)

Ejecutado sobre el snapshot real de `Polihome-API` (119 archivos elegibles tras excluir `pnpm-lock.yaml`, lote #1 = 15 archivos analizados por Gemini, 104 fuera del lote con advertencia explícita):

| Ejecución | CBM | Hallazgos reales | Rechazados | Tokens (in / out / total) | Diferencia de tokens | Reporte |
| --- | --- | --- | --- | --- | --- | --- |
| Antes de correcciones (navegador) | No (`ENOENT`) | **0** | 0 | 28,854 / 41 / 28,895 | Línea base | `reports/server-runs/a1de6952-...json` |
| Después — Sin CBM | No | **3** (2 arch, 1 test) | 0 | 45,963 / 545 / **46,508** | Referencia | `reports/polihome-no-cbm.json` |
| Después — Con CBM (`v0.12.1`) | **Sí** (107 archivos enlazados) | **1** (1 sec `high`) | 0 | 40,102 / 249 / **40,351** | **-6,157 tokens (-13.2%)** | `reports/polihome-with-cbm.json` |

### Hallazgos reales confirmados en `Polihome-API`
- **Seguridad (`high`):** `src/routes/userRoutes.js:105` — rutas `GET/PUT/DELETE /:id` sin middleware `authenticateToken` ni validación de rol (detectado en la corrida con CBM).
- **Arquitectura (`high`):** `src/controllers/userController.js:44` — consultas directas a Mongoose (`userModel.find()`) dentro del controlador HTTP.
- **Arquitectura (`medium`):** `src/utils/socketioServer.js:53` — orígenes CORS/Socket.IO hardcodeados en la utilidad en lugar de `config.js`.
- **Testing (`high`):** `tests/profile_endpoint_compat_test.js:10` — importación relativa rota fuera del repositorio (`../../Polihome/src/context/authVerificationCore.js`).

> **Nota sobre cobertura de proyectos grandes:** en `Polihome-API` (119 archivos elegibles), el lote 1 analizó 15 archivos de mayor prioridad y notificó los 104 restantes. Con el selector de **Alcance y lote** (`focusPaths` + `batch`), el usuario puede auditar áreas específicas (ej. `src/routes`, `src/controllers`, `src/middlewares`) o avanzar a `Lote 2/3/4` sin disparar el consumo de tokens.

## 4. Pruebas automatizadas (`npm run check:all`)

- **Backend (21/21 aprobadas, sin llamadas reales a Gemini):**
  - `tests/cbm.test.ts` (v0.12 tabular + JSON `list_projects`, reutilización de índice, resúmenes por agente y enmascaramiento).
  - `tests/gemini.test.ts` (401, 429, timeout, respuesta vacía con `finishReason`, JSON inválido y bloques markdown).
  - `tests/github.test.ts` (URL pública, bloqueo SSRF/credenciales, extracción USTAR sin symlinks ni `.env`).
  - `tests/orchestrator.test.ts` (4 agentes, `--dry-run`, fallback CBM).
  - `tests/scanner.test.ts` (exclusión de `node_modules`, `.env`, lockfiles, symlinks/junctions, priorización diversificada y `focusPaths`).
  - `tests/server.test.ts` (subida segura, bloqueo traversal, `GET /api/projects/:id/structure`, SSE y métricas unificadas navegador + servidor).
  - `tests/skills-integration.test.ts` (verificación SHA-256 de los 4 `SKILL.md` sin alteraciones).
  - `tests/validation.test.ts` (rechazo de rutas no autorizadas y conteo de motivos).
- **Frontend (`web/` Vitest — 3/3 aprobadas):**
  - `web/src/filter.test.ts` (exclusión de `node_modules`, `.git`, `.env`, claves, lockfiles, archivos grandes y cálculo de áreas).
  - `web/src/pdf.test.ts` (generación de PDF con 0 hallazgos y con 25 hallazgos en español, sin llamadas a Gemini).
