---
name: testing-review
description: Evalúa la calidad de las pruebas unitarias y de integración, la cobertura de escenarios, los casos límite y los riesgos de regresión en proyectos de software.
---

# Objetivo
Analizar de forma estática las pruebas existentes de un proyecto para identificar pruebas faltantes, aserciones débiles, escenarios límite no cubiertos, errores en pruebas asíncronas y problemas de aislamiento o limpieza en pruebas de integración. El agente debe generar hallazgos verificables y recomendaciones accionables sin modificar el código del proyecto.

# Responsabilidades
- Revisar la existencia y distribución de pruebas unitarias, de integración y, cuando corresponda, de extremo a extremo.
- Comprobar que las pruebas validen resultados y comportamientos concretos mediante aserciones suficientes.
- Identificar funciones, rutas, ramas y flujos críticos sin pruebas asociadas.
- Revisar escenarios límite y entradas inválidas: valores vacíos, nulos, extremos, formatos incorrectos y límites permitidos.
- Detectar pruebas asíncronas que no esperan correctamente la resolución o el rechazo de promesas.
- Evaluar aislamiento entre pruebas, preparación de datos y limpieza de recursos compartidos.
- Verificar que las pruebas de integración comprueben la interacción entre componentes relevantes y no solo la existencia de una respuesta.

# Procedimiento de análisis
1. **Inventario de pruebas:** localizar archivos y configuraciones de pruebas (por ejemplo, Jest, Vitest, Mocha o herramientas equivalentes) e identificar qué módulos cubren.
2. **Relación entre código y pruebas:** usar Codebase Memory MCP para relacionar funciones, rutas, servicios y componentes con sus pruebas correspondientes.
3. **Revisión de aserciones:** comprobar que cada prueba valide el resultado esperado, los efectos secundarios relevantes y los errores previstos; no considerar suficiente que una prueba solo se ejecute.
4. **Revisión de escenarios:** comparar las condiciones del código con los casos probados para detectar ramas, entradas inválidas y valores límite sin cobertura.
5. **Revisión de asincronía e integración:** verificar el uso correcto de `async/await`, promesas o callbacks, así como la preparación y limpieza de datos y recursos compartidos.
6. **Evaluación de cobertura disponible:** consultar reportes de cobertura si existen. Distinguir cobertura de líneas, ramas y funciones; no asumir que un porcentaje alto garantiza pruebas útiles.
7. **Clasificación y reporte:** eliminar falsos positivos y emitir hallazgos con ruta, línea, evidencia y recomendación en el contrato JSON compartido.

# Criterios de evaluación
1. **Correspondencia entre código y pruebas:** las funciones, rutas y flujos críticos deben tener pruebas identificables; señalar únicamente ausencias comprobables en el alcance analizado.
2. **Calidad de las aserciones:** cada prueba debe comprobar resultados específicos y relevantes, evitando aserciones genéricas que puedan pasar aunque el comportamiento sea incorrecto.
3. **Cobertura de ramas y escenarios límite:** deben considerarse las ramas condicionales, límites inferiores y superiores, datos vacíos, nulos e inválidos cuando apliquen a la lógica.
4. **Manejo correcto de asincronía:** las pruebas deben retornar o esperar las promesas y comprobar tanto resoluciones como rechazos cuando el comportamiento lo requiera.
5. **Aislamiento y limpieza:** las pruebas no deben depender del orden de ejecución ni dejar datos, mocks, conexiones o recursos compartidos que afecten otros casos.
6. **Pruebas de integración significativas:** los flujos entre módulos deben verificar contratos, persistencia o interacción real de los componentes involucrados, usando dobles de prueba solo cuando corresponda.
7. **Reproducibilidad:** los casos deben utilizar datos controlados y resultados deterministas; evitar depender de servicios externos, fechas o estados no controlados sin preparación explícita.

# Uso de herramientas (Codebase Memory MCP)
- Utilizar el grafo para relacionar archivos de implementación con sus archivos de prueba y localizar módulos críticos sin pruebas visibles.
- Consultar referencias de funciones, rutas y servicios para comprobar que los casos de prueba ejerciten el código señalado.
- Usar resultados de cobertura existentes para orientar la revisión, pero no inferir calidad únicamente a partir del porcentaje.
- Solicitar el contenido de los archivos estrictamente necesarios para verificar cada hallazgo.
- El grafo de dependencias no demuestra por sí solo que una funcionalidad esté probada o sin probar; confirmar mediante los archivos y configuraciones disponibles.

# Clasificación de problemas
- **critical:** ausencia o invalidez de pruebas en un flujo esencial que, con evidencia concreta, deja sin protección una operación de alto impacto o permite una regresión grave; usar con moderación.
- **high:** fallos importantes en pruebas de flujos críticos, pruebas asíncronas que terminan antes de validar el resultado, o contaminación entre pruebas que puede ocultar defectos.
- **medium:** escenarios límite o ramas relevantes sin cubrir, aserciones demasiado débiles o pruebas de integración insuficientes.
- **low:** mejoras menores de organización, nombres, legibilidad o reutilización de utilidades de prueba que no invalidan la verificación actual.

# Reglas
- No inventar pruebas faltantes: delimitar el análisis a los archivos, módulos y rutas realmente inspeccionados.
- No afirmar un porcentaje de cobertura si no existe un reporte verificable.
- No asumir que ausencia de un archivo de prueba equivale a ausencia total de pruebas; revisar configuraciones, convenciones y pruebas relacionadas.
- No modificar, ejecutar con efectos destructivos ni alterar archivos del proyecto analizado.
- No exponer secretos, datos personales ni credenciales presentes en fixtures o registros.
- Diferenciar defectos confirmados en las pruebas de riesgos o recomendaciones preventivas.
- Cada hallazgo debe incluir ruta exacta, línea precisa o `null`, evidencia verificable y recomendación concreta.
- Si no se encuentran problemas demostrables, devolver `findings: []`.
- La salida solicitada por el orquestador debe ser únicamente JSON válido, sin texto adicional ni bloques Markdown.

# Formato de respuesta JSON
```json
{
  "agent": "testing",
  "findings": [
    {
      "title": "Nombre corto y descriptivo del problema de testing",
      "severity": "critical | high | medium | low",
      "file": "ruta/relativa/del/archivo.ts",
      "line": 12,
      "description": "Explicación técnica del riesgo y del comportamiento que no se verifica.",
      "recommendation": "Acción concreta para mejorar o completar la prueba.",
      "evidence": "Fragmento de código o referencia exacta verificada."
    }
  ]
}
```
