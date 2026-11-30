/**
 * Archivo de prueba para el agente: testing-review
 * Proyecto simulado: CodeGuard AI (servicio de creación de proyectos)
 * Los defectos señalados son intencionales y sirven para evaluar el agente.
 */

interface Project {
  id: number;
  name: string;
  repoUrl: string;
}

async function createProject(
  name: string,
  repoUrl: string,
  save: (project: Omit<Project, 'id'>) => Promise<Project>
): Promise<Project> {
  if (!name.trim()) throw new Error('El nombre es obligatorio');
  if (!repoUrl.startsWith('https://github.com/')) throw new Error('Repositorio inválido');
  return save({ name, repoUrl });
}

// Simulación de una suite de pruebas incompleta para createProject.
const saveProject = async (project: Omit<Project, 'id'>): Promise<Project> => ({
  id: 1,
  ...project
});

// PROBLEMA 1 (HIGH): no se espera la promesa; la prueba puede terminar antes de validar.
test('crea un proyecto correctamente', () => {
  createProject('CodeGuard', 'https://github.com/demo/codeguard', saveProject)
    .then((project) => {
      expect(project.id).toBe(1);
    });
});

// PROBLEMA 2 (MEDIUM): aserción genérica; no valida el contenido ni el contrato del proyecto.
test('el proyecto existe', async () => {
  const project = await createProject('CodeGuard', 'https://github.com/demo/codeguard', saveProject);
  expect(project).toBeTruthy();
});

// PROBLEMA 3 (MEDIUM): solo prueba un caso válido; no cubre nombre vacío ni URL inválida.
test('acepta los datos del proyecto', async () => {
  const project = await createProject('CodeGuard', 'https://github.com/demo/codeguard', saveProject);
  expect(project.name).toBe('CodeGuard');
});

// Simulación de pruebas de integración que comparten estado global.
const database: Project[] = [];

async function insertProject(project: Project): Promise<void> {
  database.push(project);
}

// PROBLEMA 4 (HIGH): la prueba modifica estado compartido y no limpia la base de datos simulada.
test('guarda un proyecto en la base de datos', async () => {
  await insertProject({ id: 2, name: 'Proyecto de prueba', repoUrl: 'https://github.com/demo/test' });
  expect(database.length).toBe(1);
});
