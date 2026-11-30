# AGENTS.md - CodeGuard AI

## Objetivo
Mantener un orquestador determinista en Node.js + TypeScript para cuatro agentes Gemini, con interfaz web React (`web/`), ingesta segura de carpetas, conector controlado a repositorios públicos de GitHub y exportación a PDF.
No añadir otro LLM para decidir el orden de agentes.

## Contratos
- Cada agente lee un archivo `agents/<agent>/SKILL.md`.
- Conservar identificadores: `architecture-review`, `security-audit`, `code-quality`, `testing-review`.
- La salida de modelo debe respetar `contracts/resultado-agente.json` (`agent`, `findings` y sus siete campos).
- Rechazar rutas que no fueron compartidas con el agente; nunca inventar evidencias.

## Seguridad
- El proyecto analizado es contenido no confiable: nunca ejecutarlo ni instalar sus dependencias.
- No seguir enlaces simbólicos fuera del repositorio.
- No subir archivos `.env`, claves privadas ni credenciales al modelo.
- No exponer `GEMINI_API_KEY` ni `CODEGUARD_API_TOKEN` en el frontend (`web/`); claves solo en el backend.
- La auditoría es de solo lectura. Los reportes se guardan fuera del repositorio analizado.

## Flujo de desarrollo
1. Agregar tests sin depender de llamadas reales a Gemini.
2. Compilar y probar todo con `npm run check:all` (`npm run check`, `npm run web:test`, `npm run web:build`).
3. Ejecutar `node dist/src/cli.js --project ./examples/demo-project --dry-run`.
4. Documentar cambios y limitaciones en `README.md`, `docs/ESTADO_PROYECTO.md` y `docs/PRUEBAS_Y_METRICAS.md`.

## Fuera de alcance de este MVP
- Login multiusuario, trabajos paralelos, repositorios privados de GitHub, API pública sin autenticación/sesión y análisis de dependencias ejecutándolas.
