# Estado del Proyecto - CodeGuard AI

Actualizado: 2026-11-29

## 1. Diagnóstico y correcciones implementadas

- **Proyecto real `Polihome-API` (antes 0 hallazgos -> ahora hallazgos reales verificables):**
  - Se corrigió la priorización de archivos en [src/context.ts](file:///c:/Users/luise/Downloads/CodeGuard-Orquestador/src/context.ts) con selección diversificada por especialidad (evitando que `README.md`, `audit/evidence/*.json`, lockfiles o archivos de prueba desplacen controladores, rutas y servicios), escala logarítmica de tamaño para detectar monolitos y ventanas de inicio+fin en archivos largos.
  - Se excluyeron lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, etc.) en [src/scanner.ts](file:///c:/Users/luise/Downloads/CodeGuard-Orquestador/src/scanner.ts) y [web/src/filter.ts](file:///c:/Users/luise/Downloads/CodeGuard-Orquestador/web/src/filter.ts).
  - Se conservó intacto el contenido de las cuatro skills en `agents/*/SKILL.md` (verificado por SHA-256).
- **Integración real de Codebase Memory MCP (`v0.12.1`):**
  - Se instaló `codebase-memory-mcp.exe v0.12.1` en `%LOCALAPPDATA%\Programs\codebase-memory-mcp\`.
  - Se actualizó [src/cbm.ts](file:///c:/Users/luise/Downloads/CodeGuard-Orquestador/src/cbm.ts) para auto-detectar el binario en Windows, invocar el protocolo CLI real de `v0.12.1` (`cli --quiet --json <tool> '<json>'`), consultar y reutilizar índices con `list_projects`, enriquecer cada agente con `get_architecture` + `search_graph` y mantener fallback seguro.
- **Estrategia para proyectos grandes:**
  - Endpoints `GET /api/projects/:id/structure` y `GET /api/projects/workspace/:name/structure` para descubrir áreas del proyecto.
  - Soporte en CLI (`--scope`, `--batch`), API (`focusPaths`, `batch`) y React UI ("Alcance y lote") para analizar partes específicas o bloques sucesivos sin enviar todo el repositorio a Gemini.
  - Listado explícito de archivos efectivamente analizados por Gemini vs archivos elegibles fuera del lote.
- **Métricas unificadas navegador + servidor:**
  - El frontend envía `clientStats` en `POST /api/projects` y el backend consolida `summary.ingestion` (`detectedFiles`, `browserExcludedFiles`, `uploadedFiles`, `backendExcludedFiles`, `totalExcludedFiles`, `indexedFiles`, `analyzedByGeminiFiles`, `unanalyzedEligibleFiles`), eliminando la contradicción entre excluidos del navegador y del reporte.

## 2. Estado por componente

| Componente | Estado | Notas |
| --- | --- | --- |
| Orquestador y 4 skills | **Verificado** | Paridad CLI vs API comprobada en `examples/audit-demo` (17 vs 18 hallazgos, 0 rechazados). |
| Codebase Memory MCP (`v0.12.1`) | **Verificado en local** | Indexación, reutilización de índice y consulta de grafo probadas en `audit-demo` y `Polihome-API`. |
| Ingesta web segura + GitHub público | **Verificado** | Carga por lotes, límites, TTL, bloqueo traversal/SSRF, sin ejecutar código externo. |
| Dashboard React + SSE + PDF | **Verificado** | Reconexión SSE, selector de áreas/lotes, métricas consistentes y exportación PDF multipágina. |
| FastAPI | **Integrado** | Sirve la demo pública, el panel privado con GitHub y la API autenticada. Arranca el orquestador Node.js en loopback y retransmite SSE. |

## 3. Limitaciones y notas de despliegue

- **Proyectos muy grandes:** una corrida por defecto analiza un lote priorizado para controlar tokens y tiempos; para cobertura ampliada usar el selector de áreas o lotes sucesivos.
- **Despliegue público:** el contenedor en Render sirve la demo por HTTPS. El panel se habilita mediante GitHub OAuth para una cuenta autorizada o un enlace de invitación revocable para evaluación. El token del proceso interno se genera en FastAPI. La sesión se pierde cuando el servicio se reinicia.
- **Archivos en Render Free:** las cargas y reportes guardados localmente en el servidor se pierden al suspender o reiniciar el servicio. La imagen utiliza el índice determinista. El binario opcional de Codebase Memory MCP y el almacenamiento persistente para sus índices requieren configuración adicional.
