# Configurar Gemini para CodeGuard AI

## Qué necesito de Google

Una sola **API Key de Google AI Studio** perteneciente a un proyecto que tenga acceso a Gemini. No se necesitan cuatro claves, ni contraseña de Google, ni código de verificación, ni una cuenta distinta para cada agente. Gemini Pro y ChatGPT Business no son las claves de la API.

1. Crear o elegir un proyecto en https://aistudio.google.com/api-keys .
2. Generar una clave API. **No la compartas por mensajes, capturas o repositorios.**
3. Duplicar `.env.example` como `.env` en la carpeta raíz de este backend.
4. Escribir la clave después de `GEMINI_API_KEY=` (sin comillas).
5. Mantener `GEMINI_MODEL=gemini-3.5-flash-lite` o cambiarlo por otro modelo de texto permitido para el proyecto.
6. Comprobar el plan y las cuotas de ese proyecto en Google AI Studio. La presencia de RPM/RPD no demuestra por sí sola que la cuenta sea de nivel gratuito.

```dotenv
GEMINI_API_KEY=PEGA_AQUI_TU_CLAVE_LOCALMENTE
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_MIN_INTERVAL_MS=4500
GEMINI_MAX_DAILY_REQUESTS=100
```

Ejecutar la validación **sin clave ni costos**:

```powershell
node dist/src/cli.js --project ./examples/demo-project --dry-run
node --test dist/tests/*.test.js
```

Con la clave guardada en `.env`, probar un análisis real de ejemplo:

```powershell
node dist/src/cli.js --project ./examples/demo-project --out ./reports/gemini-real.json
```

**Privacidad:** el backend envía a Gemini extractos del código analizado, después de filtros y enmascaramiento básico, que no garantizan eliminar todos los secretos. No analices proyectos privados o de clientes sin autorización y sin considerar las condiciones de datos del nivel de API.

**Si va a Railway:** configurar `GEMINI_API_KEY` como variable secreta del servicio backend (no en React). El despliegue público requiere autenticación y una estrategia de carga de archivos adicionales que todavía no están implementadas.

La API utiliza REST `generateContent` desde Node.js con `x-goog-api-key`. El orquestador es determinista y sus 4 agentes comparten una clave.

Referencia de modelo: https://ai.google.dev/gemini-api/docs/pricing
