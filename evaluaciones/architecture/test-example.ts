/**
 * Archivo de prueba para el agente: architecture-review
 * Proyecto simulado: CodeGuard AI (Controlador de proyectos - Backend)
 */

// Simulación de interfaces internas para evitar errores de compilación aislada
interface Request {
  params: { id?: string; userId?: string };
  body: { name?: string; repoUrl?: string; role?: string };
}

interface Response {
  status: (code: number) => { json: (data: unknown) => void };
}

// PROBLEMA 1 (CRITICAL): Mezcla de acceso directo a base de datos dentro de la capa de Controladores HTTP
class DirectDatabaseConnection {
  static async executeRawSql(query: string, params: unknown[]) {
    return { query, params, rows: [] };
  }
}

export class ProjectController {
  // PROBLEMA 2 (HIGH): "God Method" que mezcla validación HTTP, lógica de negocio, persistencia SQL y notificaciones
  static async createAndAuditProject(req: Request, res: Response) {
    const { name, repoUrl, role } = req.body;

    // Lógica de negocio acoplada en el controlador
    if (!repoUrl || !repoUrl.startsWith('https://github.com/')) {
      return res.status(400).json({ error: 'URL de repositorio inválida' });
    }

    const isEnterprise = role === 'ADMIN' && name && name.length > 5;
    const priorityScore = isEnterprise ? 100 : 50;

    // Consulta SQL directa desde la capa de presentación/ruta (violación de separación de capas)
    const dbResult = await DirectDatabaseConnection.executeRawSql(
      'INSERT INTO projects (name, repo_url, priority) VALUES ($1, $2, $3)',
      [name, repoUrl, priorityScore]
    );

    // PROBLEMA 3 (MEDIUM): URL de servicio externo/microservicio hardcodeada en el código fuente
    const analyzerEndpoint = 'http://localhost:5000/api/internal/analyze';

    // PROBLEMA 4 (HIGH): Acoplamiento directo con detalles de UI del frontend en la respuesta del backend
    return res.status(201).json({
      toastColor: '#10B981',
      redirectFrontendRoute: '/dashboard/projects/new-modal',
      endpointUsed: analyzerEndpoint,
      record: dbResult
    });
  }
}