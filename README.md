# CodeGuard AI — Orquestador Multiagente + Dashboard Web

Auditor de proyectos de software con un dashboard **React (Vite)** servido por **FastAPI (Python)** y un orquestador **Node.js 22 + TypeScript**. Coordina de forma determinista cuatro agentes especializados con Gemini (`architecture-review`, `security-audit`, `code-quality`, `testing-review`).

## Capacidades actuales

- **Orquestador determinista (CLI + HTTP API + SSE):** ejecuta las 4 skills originales en `agents/<agente>/SKILL.md` con validación estricta del contrato `contracts/resultado-agente.json` y diagnósticos por agente (sin exponer secretos).
- **Dashboard React (`web/`):**
  - **Seleccionar carpeta (`webkitdirectory`):** filtra en navegador y servidor `node_modules`, `.git`, `dist`, `.env`, claves y binarios; sube archivos en lotes pequeños con barra de progreso.
  - **Repositorio público de GitHub:** importa archivos de repositorios públicos (`https://github.com/owner/repo`) mediante descarga controlada con protección SSRF y sin ejecutar hooks ni submódulos.
  - **Progreso real por SSE:** muestra el estado de cada agente (`pendiente`, `ejecutando`, `completado`, `fallido`, `omitido`) y se reconecta automáticamente al recargar la página.
  - **Filtros y exportación PDF:** filtra por agente, severidad y texto; exporta un informe PDF profesional en español directamente desde el JSON del reporte (sin llamadas adicionales a Gemini).
- **Codebase Memory MCP (opcional):** soporta consulta de `list_projects`, reutilización de índices existentes y fallback seguro al índice determinista si el binario no está instalado.

## Inicio rápido (Windows / PowerShell)

Requisitos para la aplicación web completa: **Node.js 22+** y **Python 3.13**.

```powershell
# 1. Instalar dependencias del backend y frontend
npm install
npm --prefix web install

# 2. Compilar y ejecutar todas las pruebas (sin consumir API de Gemini)
npm run check:all

# 3. Probar CLI en modo simulación (0 tokens, 0 hallazgos ficticios)
node dist/src/cli.js --project ./examples/demo-project --dry-run --out ./reports/ensayo.json
```

### Ejecutar aplicación web completa en local

Desde PowerShell en la raíz del proyecto:

```powershell
npm run build
npm run web:build
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
& .\.venv\Scripts\python.exe fastapi_app.py
```

Abre `http://127.0.0.1:8000` para usar la demo. FastAPI sirve el panel privado de React y transmite las respuestas de la API, incluidos los eventos SSE, desde un proceso Node.js en `127.0.0.1:3001`. Puedes habilitar el acceso privado local con una app OAuth de GitHub y el callback `http://127.0.0.1:8000/auth/github/callback`. El flujo local con recarga de Vite utiliza `npm start` y `npm run web:dev` en dos terminales.

### Alojar gratis en Render

1. Sube el código a un repositorio de GitHub, excluyendo `.env`, reportes y cualquier archivo con credenciales.
2. En Render crea un **Web Service**, conecta el repositorio, elige **Docker** y selecciona la instancia **Free**. El `Dockerfile` compila React y TypeScript y arranca FastAPI en el `PORT` de Render.
3. En **Health Check Path**, usa `/healthz`. Despliega, abre la URL HTTPS `onrender.com` y prueba la demo pública.
4. Para habilitar el panel privado, registra una [OAuth App en GitHub](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) con la URL HTTPS del servicio como **Homepage URL** y esa misma URL seguida de `/auth/github/callback` como **Authorization callback URL**.
5. En **Environment** de Render, guarda `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` y `GITHUB_OAUTH_ALLOWED_ID` (el ID numérico de la cuenta autorizada). Para auditorías reales agrega `GEMINI_API_KEY`. Luego usa **Entrar con GitHub** desde la página principal.

Render comparte 750 horas gratuitas mensuales por espacio de trabajo. Suspende el servicio tras 15 minutos de inactividad y el siguiente acceso puede tardar alrededor de un minuto. Las carpetas cargadas y el historial de reportes se pierden al suspender, reiniciar o redesplegar. Descarga los PDF que quieras conservar. Las auditorías reales consumen la cuota de Gemini. [Plan gratuito de Render](https://render.com/docs/free) · [Servicios web de Render](https://render.com/docs/web-services)

Para una evaluación, configura `CODEGUARD_REVIEW_TOKEN` con un valor aleatorio de 32 a 128 caracteres URL-safe y comparte `https://<servicio>.onrender.com/auth/review#<valor>` directamente con el evaluador. El enlace abre el panel y permite usar Gemini si configuraste `GEMINI_API_KEY`. El acceso comparte el historial de esa instancia. Retira o cambia la variable y redespliega para revocar la invitación.

## Auditoría real con Gemini (CLI)

1. Copia `.env.example` a `.env` y define `GEMINI_API_KEY` (nunca la coloques en `web/`).
2. Ejecuta sobre el proyecto de prueba con errores intencionales (`examples/audit-demo`):

```powershell
node dist/src/cli.js --project ./examples/audit-demo --out ./reports/gemini-real-audit-demo.json
```

> Nota: `examples/demo-project` es un proyecto mínimo de 3 archivos sin defectos reales diseñado para verificar que los agentes no inventen hallazgos. Usa `examples/audit-demo` para comprobar detección real en las 4 áreas.

## Cómo instalar y activar Codebase Memory MCP (CBM)

Codebase Memory MCP es opcional y aporta un grafo de arquitectura y funciones (`get_architecture` + `search_graph`) para priorizar archivos relevantes por agente. Si no está instalado, CodeGuard hace fallback automático sin fallar.

1. Instala el binario oficial (`v0.12.1+`) desde `https://github.com/DeusData/codebase-memory-mcp/releases` en espacio de usuario (Windows, sin permisos de administrador):
   ```powershell
   $dir = Join-Path $env:LOCALAPPDATA 'Programs\codebase-memory-mcp'
   New-Item -ItemType Directory -Force -Path $dir | Out-Null
   Invoke-WebRequest -Uri https://github.com/DeusData/codebase-memory-mcp/releases/download/v0.12.1/codebase-memory-mcp-windows-amd64.zip -OutFile "$env:TEMP\cbm.zip"
   Expand-Archive -Path "$env:TEMP\cbm.zip" -DestinationPath $dir -Force
   & "$dir\codebase-memory-mcp.exe" --version
   ```
   CodeGuard detecta automáticamente `%LOCALAPPDATA%\Programs\codebase-memory-mcp\codebase-memory-mcp.exe` en Windows cuando `CBM_BIN=codebase-memory-mcp`.
2. Actívalo en `.env` o desde el dashboard/CLI:
   ```dotenv
   CBM_ENABLED=true
   CBM_BIN=codebase-memory-mcp
   ```
   En CLI (con soporte opcional de `--scope` y `--batch` para proyectos grandes):
   ```powershell
   node dist/src/cli.js --project ./examples/audit-demo --cbm --out ./reports/con-cbm.json
   node dist/src/cli.js --project ./examples/audit-demo --scope backend/src/routes,backend/src/services --batch 1
   ```

## Endpoints de la API HTTP

- `GET /api/health` — estado del servidor, modelo, disponibilidad de clave y límites de subida.
- `GET /api/agents` — lista de agentes y directorio de skills.
- `GET /api/projects` — proyectos locales en `WORKSPACE_ROOT` y proyectos temporales listos.
- `POST /api/projects` — inicia sesión de carga temporal en `STAGED_ROOT/<uuid>`.
- `POST /api/projects/:id/files` — recibe lotes de archivos filtrados (rechaza traversal, `.env` y binarios).
- `POST /api/projects/:id/complete` — finaliza la carga para habilitar la auditoría.
- `DELETE /api/projects/:id` — elimina los archivos temporales del proyecto.
- `POST /api/projects/github` — importa un repositorio público de GitHub de forma acotada.
- `POST /api/runs` — inicia una auditoría (`{ "project": "audit-demo", "dryRun": false }` o `{ "projectId": "<uuid>", "dryRun": false }`).
- `GET /api/runs`, `GET /api/runs/:id`, `GET /api/runs/:id/events` (SSE).

## Seguridad y despliegue

- **Solo lectura:** ningún código del proyecto analizado se ejecuta ni se instalan sus dependencias.
- **Claves solo en backend:** `GEMINI_API_KEY` y `CODEGUARD_API_TOKEN` jamás deben incluirse en `web/` ni en repositorios Git.
- **Acceso desde Internet:** la demo muestra un resultado de simulación generado una vez al arrancar con `examples/demo-project`. El panel y la API requieren una sesión creada por GitHub o por el enlace de invitación. La sesión dura hasta ocho horas y termina también al reiniciar el servicio. FastAPI genera el token interno de Node.js en cada arranque y lo envía únicamente por loopback. `/healthz` publica solo el estado del servicio.

## Documentación adicional

- [AGENTS.md](AGENTS.md) — reglas y contratos del proyecto.
- [CONFIGURAR_GEMINI.md](CONFIGURAR_GEMINI.md) — configuración de Google AI Studio.
- [docs/ESTADO_PROYECTO.md](docs/ESTADO_PROYECTO.md) — estado por fase y limitaciones.
- [docs/PRUEBAS_Y_METRICAS.md](docs/PRUEBAS_Y_METRICAS.md) — resultados reales, diagnóstico y cobertura de pruebas.
