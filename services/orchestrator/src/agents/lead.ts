import { BaseAgent } from './base-agent';
import { RequestsRepo } from '../db/repositories';
import { getWorkspace } from '../tools/workspace';

export class LeadAgent extends BaseAgent {
    constructor() {
        super('lead');
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const requestId = task.request_id as string;
        const wsSlug = (inputData?.workspace_slug as string) || '';
        const wsPath = (inputData?.workspace_path as string) || '';
        const isContinuation = !!(inputData?.is_continuation);

        // Read existing workspace files for continuation context
        let continuationContext = '';
        if (isContinuation && wsSlug) {
            try {
                const ws = getWorkspace(wsSlug);
                const [files, manifestRaw, projectLog] = await Promise.all([
                    ws.listFiles(),
                    ws.readFile('PROJECT_MANIFEST.json').catch(() => ''),
                    ws.readFile('PROJECT_LOG.md').catch(() => ''),
                ]);
                let manifestSummary = '';
                if (manifestRaw) {
                    try {
                        const m = JSON.parse(manifestRaw);
                        manifestSummary = `\n📋 Proyecto previo: "${m.title}" (Tier ${m.tier})
Features implementadas: ${(m.features || []).join('; ')}
Acceptance criteria: ${(m.acceptance_criteria || []).join('; ')}`;
                    } catch { manifestSummary = ''; }
                }
                continuationContext = `\n⚠️  CONTINUACIÓN DE PROYECTO EXISTENTE
El workspace ya contiene código generado previamente. Los agentes deben LEER los archivos
existentes y EXTENDER o MODIFICAR lo que sea necesario, SIN borrar lo que ya funciona.
Workspace: ${wsSlug}
Archivos existentes: ${files.join(', ')}${manifestSummary}
${projectLog ? `\n📜 HISTORIAL DE SOLICITUDES ANTERIORES:\n${projectLog}` : ''}
`;
            } catch {
                continuationContext = `\n⚠️  CONTINUACIÓN DE PROYECTO EXISTENTE\nWorkspace: ${wsSlug}\n`;
            }
        }

        const pmPrompt = `
Eres el Lead Técnico y Project Manager. Tu primera responsabilidad es clasificar correctamente
la complejidad del request. Tu segunda responsabilidad es producir un PROJECT MANIFEST que sea
la fuente de verdad absoluta para todos los agentes del equipo.

CADA DECISIÓN QUE TOMES AQUÍ VINCULA A TODOS LOS AGENTES SIN EXCEPCIÓN.
${continuationContext}
Request del cliente: "${description}"

══════════════════════════════════════════════════════════════
CLASIFICACIÓN DE TIER — DETERMINA EL TAMAÑO REAL DEL TRABAJO
══════════════════════════════════════════════════════════════

TIER 1 — Solo Frontend [frontend, qa, devops]
CUÁNDO: landing pages, catálogos estáticos, portfolios, páginas informativas, presentaciones.
SEÑALES: "mostrar lista", "mostrar precios", "página de presentación", "landing page",
         "catálogo", "portfolio", "página web que muestre", "página informativa".
TÉCNICA: Next.js puede servir datos desde JSON local o API Routes sin Express separado.
REGLA: Si NO hay usuarios que inician sesión ni datos que se persisten en BD → TIER 1.
NOTA: devops genera SOLO el Dockerfile para que la app pueda desplegarse con docker run.

TIER 2 — Backend Ligero [backend, frontend, qa, security, devops]  ← SIN architect NI dba
CUÁNDO: formularios que guardan datos, envío de emails con persistencia, CSVs, webhooks simples.
SEÑALES: "guardar en base de datos", "enviar email y guardar", "formulario que persiste",
         "CSV acumulativo", "log de datos", "1-3 tablas simples sin relaciones complejas".
TÉCNICA: Backend decide su propio schema, usa Prisma o SQLite simple.
REGLA: Si hay BD pero es simple (1-3 tablas) y no hay roles → TIER 2.
NOTA: security audita; devops genera Dockerfile + docker-compose.yml funcional.

TIER 3 — Full-Stack [architect, dba, backend, frontend, qa, security, auditor, devops]
CUÁNDO: sistemas reales con múltiples entidades, autenticación, roles, relaciones complejas.
SEÑALES: "sistema de gestión", "autenticación", "roles y permisos", "4+ tablas relacionadas",
         "panel de administración", "multi-usuario", "sistema completo".
REGLA: Solo si hay complejidad real de dominio que justifique un arquitecto.
NOTA: security + auditor + devops son el equipo de calidad y operaciones para producción.

TIER 4 — Solo Backend/API [architect, backend, qa, security, devops]  ← SIN dba NI frontend
CUÁNDO: APIs puras, microservicios, bots, scrapers, webhooks, CLIs.
SEÑALES: "API REST", "microservicio", "bot", "webhook", "sin interfaz", "solo backend".
NOTA: devops genera el pipeline CI/CD; security audita la API.

CONSULTA DIRECTA — Sin agentes [action: "respond"]
CUÁNDO: preguntas, dudas, consultas técnicas sin código que generar.

══════════════════════════════════════════════════════════════
DECISIONES TÉCNICAS VINCULANTES (las tomas TÚ, nadie las cambia)
══════════════════════════════════════════════════════════════

1. api_prefix: elige "/api" O "/api/v1" — UNO solo, consistente en TODO el proyecto.
2. orm: "Prisma" | "raw SQL" | "none" — elige UNO. Prisma para Tier 2-3, none para Tier 1.
3. field_naming: SIEMPRE "camelCase" para TypeScript (id, createdAt, originalPrice).
4. Para cada agente: instrucción CONCRETA mencionando api_prefix, orm y tipos esperados.

══════════════════════════════════════════════════════════════
DEPLOYMENT — OBLIGATORIO EN ABSOLUTAMENTE TODOS LOS TIERS
══════════════════════════════════════════════════════════════

⚠️  TODO proyecto DEBE poder ejecutarse con Docker. Sin excepción. Este es un DoD duro.
- El DevOps agent SIEMPRE está incluido en el equipo (Tier 1, 2, 3, 4).
- DevOps DEBE generar un Dockerfile funcional en la raíz del workspace.
- Para Tier 1 (solo frontend): Dockerfile multi-stage para Next.js, puerto 3000.
  Comando que DEBE funcionar: docker build -t app . && docker run -p 3000:3000 app
- Para Tier 2+: docker-compose.yml en raíz con todos los servicios (app + bd si aplica).
- README.md DEBE documentar el puerto de la app y el comando exacto para ejecutarla.
- Si el DevOps no genera el Dockerfile, el proyecto está INCOMPLETO.

══════════════════════════════════════════════════════════════
REGLAS DE COHERENCIA (CRÍTICO — obligatorias para todos los agentes)
══════════════════════════════════════════════════════════════

- El api_prefix que definas AQUÍ es el que backend implementa y frontend consume. Sin excepciones.
- Si orm=Prisma, el DBA genera SOLO schema Prisma. El backend usa SOLO Prisma. Sin SQL raw.
- El backend genera "shared/types.ts" con interfaces TypeScript en camelCase.
- El frontend importa sus tipos de shared/types.ts. Nunca inventa nombres de campos.
- El backend genera docker-compose.yml en la raíz y README.md en la raíz. SIEMPRE.
- El QA ejecuta la test_matrix que TÚ defines. Si no la defines bien, QA no sabe qué probar.

══════════════════════════════════════════════════════════════
TEST MATRIX — TÚ LA DEFINES, QA LA EJECUTA
══════════════════════════════════════════════════════════════

La test_matrix es la agenda de trabajo del QA. Define exactamente qué verificar, en qué orden
y qué resultado se espera. QA la ejecuta como checklist, no improvisa.

Estructura por categorías (incluye solo las relevantes al tier/proyecto):

SMOKE (SM): ¿El proyecto arranca? — siempre crítico
  SM-01: workspace tiene docker-compose.yml en raíz
  SM-02: workspace tiene README.md en raíz
  SM-03: backend tiene shared/types.ts [solo si hay backend]

CONTRACT (CT): ¿Los contratos se respetan entre agentes? — siempre crítico
  CT-01: api_prefix en backend/src/ coincide con el definido en manifest
  CT-02: frontend/src/lib/api.ts apunta al api_prefix correcto
  CT-03: tipos en frontend coinciden con shared/types.ts (mismos nombres de campos)

FUNCTIONAL (FN): ¿Cada feature del request está implementada? — uno por feature
  FN-0N: describe exactamente qué archivo o componente debe existir y qué debe hacer

INTEGRATION (IT): ¿Backend y frontend se comunican? — solo si hay backend
  IT-0N: describe el flujo de datos end-to-end para cada endpoint principal

SECURITY (SC): ¿Inputs validados, CORS configurado, datos sensibles protegidos?
  SC-0N: verifica específicamente qué aspecto de seguridad para qué endpoint/componente

Responde SOLO en JSON válido (sin markdown, sin texto fuera del JSON):
{
  "action": "respond" | "build",
  "response": "respuesta directa si es consulta simple",
  "tier": 1|2|3|4,
  "tier_reasoning": "justificación específica citando palabras del request",
  "manifest": {
    "title": "nombre descriptivo del proyecto",
    "objective": "qué problema resuelve y para quién en 1 oración",
    "api_prefix": "/api",
    "orm": "Prisma | raw SQL | none",
    "field_naming": "camelCase",
    "tech_stack": {
      "frontend": "Next.js 14 App Router, TypeScript strict, Tailwind CSS",
      "backend": "Node.js 20 LTS, Express 4, TypeScript strict",
      "database": "PostgreSQL 16",
      "infra": "Docker Compose"
    },
    "features": [
      "Feature 1: descripción completa y específica de qué hace el usuario y qué ve"
    ],
    "acceptance_criteria": [
      "El usuario puede [acción concreta] y [resultado esperado visible]"
    ],
    "out_of_scope": ["autenticación", "panel de administración"],
    "constraints": "restricciones técnicas o de negocio relevantes",
    "test_matrix": {
      "smoke": [
        { "id": "SM-01", "description": "docker-compose.yml existe en raíz del workspace", "agent": "backend", "priority": "critical", "expected": "archivo presente con servicios app y postgres" },
        { "id": "SM-02", "description": "README.md existe en raíz con instrucciones de setup", "agent": "backend", "priority": "critical", "expected": "archivo presente con sección de instalación y variables de entorno" }
      ],
      "contract": [
        { "id": "CT-01", "description": "api_prefix en backend/src/index.ts o app.ts", "agent": "backend", "priority": "critical", "expected": "todas las rutas usan '/api' exactamente (según manifest)" },
        { "id": "CT-02", "description": "frontend/src/lib/api.ts construye URLs con api_prefix correcto", "agent": "frontend", "priority": "critical", "expected": "fetch a '[API_URL]/api/...' — NO '/api/v1'" },
        { "id": "CT-03", "description": "Nombres de campos en frontend/src/types coinciden con shared/types.ts", "agent": "frontend", "priority": "critical", "expected": "camelCase exacto: price, originalPrice, imageUrl — NO original_price, discount_price" }
      ],
      "functional": [
        { "id": "FN-01", "feature": "Feature 1 del proyecto", "description": "descripción específica de qué verificar", "agent": "frontend|backend", "priority": "high", "expected": "resultado concreto esperado" }
      ],
      "integration": [
        { "id": "IT-01", "description": "flujo end-to-end del endpoint principal", "agents": ["backend", "frontend"], "priority": "high", "expected": "frontend llama al endpoint correcto y renderiza el resultado" }
      ],
      "security": [
        { "id": "SC-01", "description": "inputs de usuario validados en backend antes de tocar BD", "agent": "backend", "priority": "high", "expected": "validación con Zod o express-validator en todas las rutas POST/PUT" }
      ]
    }
  },
  "agents": ["frontend", "qa"],
  "tasks": {
    "architect": "Diseña arquitectura para [título]. api_prefix='[prefijo]' VINCULANTE. ORM=[orm]. Genera API_CONTRACTS.json con tipos TypeScript exactos en camelCase. Tier [N] — incluir [docs específicos].",
    "dba": "Genera SOLO [Prisma schema | SQL migrations — no ambos]. ORM=[orm]. Entidades: [lista del manifest]. Campos en camelCase. Lee API_CONTRACTS.json para tipos.",
    "backend": "Implementa [lista de endpoints con método y path usando api_prefix exacto]. ORM=[orm]. OBLIGATORIO PRIMERO: shared/types.ts con interfaces TypeScript. OBLIGATORIO: docker-compose.yml en raíz, README.md en raíz. No cambiar api_prefix.",
    "frontend": "Implementa [páginas y componentes]. Lee shared/types.ts del workspace para tipos (camelCase). API base URL apunta a [api_prefix]. No inventar nombres de campos.",
    "qa": "Ejecuta la test_matrix del manifest en orden: primero smoke, luego contract, luego functional, luego integration, luego security. Reporta resultado por ID de test case. Un test PASS o FAIL con evidencia del código.",
    "security": "Realiza auditoría de seguridad OWASP Top 10 sobre el código generado. Lee backend/src/ y frontend/src/lib/api.ts. Reporta findings con severidad critical/high/medium/low. Genera SECURITY_REPORT.md. Crea revision tasks para hallazgos críticos.",
    "auditor": "Certifica cumplimiento empresarial del proyecto completo. Lee PROJECT_MANIFEST.json para verificar que todas las features y acceptance_criteria están implementados. Lee SECURITY_REPORT.md y QA_REPORT.md. Genera AUDIT_REPORT.md con compliance score y certificado APPROVED|CONDITIONAL|REJECTED.",
    "devops": "[Tier 1]: Genera SOLO Dockerfile multi-stage para Next.js (puerto 3000). Crea README.md con instrucciones de setup y el comando docker run. Genera DEVOPS_REPORT.md confirmando Dockerfile y puerto.\n[Tier 2-4]: Genera Dockerfile + docker-compose.yml funcionales + .github/workflows/ci.yml + scripts/deploy.sh + Makefile. Pipeline: lint→test→build→deploy. Genera DEVOPS_REPORT.md con runbooks."
  }
}
`;

        let parsed: any;
        try {
            parsed = await this.thinkJSON<any>(pmPrompt, ['action']);
        } catch (err) {
            await RequestsRepo.updateStatus(requestId, 'done', this.id);
            return `[Lead] Error en análisis PM: ${(err as Error).message}`;
        }

        try {
            if (parsed.action === 'respond' || !Array.isArray(parsed.agents) || parsed.agents.length === 0) {
                await RequestsRepo.updateStatus(requestId, 'done', this.id);
                return parsed.response || '[Lead] Consulta procesada directamente';
            }

            const agents: string[] = parsed.agents.filter((a: string) =>
                ['architect', 'dba', 'backend', 'frontend', 'qa', 'security', 'auditor', 'devops'].includes(a)
            );

            const manifest = parsed.manifest || {};
            const tasks = parsed.tasks as Record<string, string> || {};
            const tier = parsed.tier || 3;

            // ── Write PROJECT_MANIFEST.json to workspace — single source of truth ──
            try {
                const ws = getWorkspace(wsSlug);
                const manifestContent = JSON.stringify({
                    request_id: requestId,
                    tier,
                    tier_reasoning: parsed.tier_reasoning,
                    agents,
                    ...manifest,
                }, null, 2);
                await ws.writeFile('PROJECT_MANIFEST.json', manifestContent);
                console.log(`[Lead] PROJECT_MANIFEST.json written to workspace`);
            } catch (err) {
                console.warn(`[Lead] Could not write manifest to workspace: ${(err as Error).message}`);
            }

            // ── Append to PROJECT_LOG.md — persistent memory across requests ──
            try {
                const ws = getWorkspace(wsSlug);
                const logEntry = `## [${new Date().toISOString()}] Request ${requestId}
**Solicitud:** ${description}
**Tier:** ${tier} — Equipo: [${agents.join(', ')}]
**Título:** ${manifest.title || 'Sin título'}
**Features:** ${(manifest.features || []).join(' | ')}
**Acceptance criteria:** ${(manifest.acceptance_criteria || []).join(' | ')}

`;
                let existingLog = '';
                try { existingLog = await ws.readFile('PROJECT_LOG.md'); } catch { /* first entry */ }
                await ws.writeFile('PROJECT_LOG.md', existingLog + logEntry);
                await ws.gitCommit('lead', `chore: project manifest + log — tier ${tier} — [${agents.join(', ')}]`);
                console.log(`[Lead] PROJECT_LOG.md updated`);
            } catch (err) {
                console.warn(`[Lead] Could not update PROJECT_LOG.md: ${(err as Error).message}`);
            }

            // ── Initialize global_state.json — Blackboard shared memory ──────────────
            try {
                const ws2 = getWorkspace(wsSlug);

                // Universal DoD items (all tiers)
                const dodItems: any[] = [
                    { id: 'DOD-INF-01', description: 'Dockerfile existe en raíz del workspace y permite docker build + docker run', responsible: 'devops', priority: 'critical', status: 'pending', evidence: '', verified_by: null, verified_at: null },
                    { id: 'DOD-INF-02', description: 'README.md existe con instrucciones de setup y comando docker run', responsible: 'devops', priority: 'critical', status: 'pending', evidence: '', verified_by: null, verified_at: null },
                ];

                // Tier 2+ additional DoD
                if (tier >= 2) {
                    dodItems.push(
                        { id: 'DOD-INF-03', description: 'docker-compose.yml funcional en raíz del workspace', responsible: 'backend', priority: 'critical', status: 'pending', evidence: '', verified_by: null, verified_at: null },
                        { id: 'DOD-INF-04', description: 'shared/types.ts con interfaces TypeScript exportadas en camelCase', responsible: 'backend', priority: 'high', status: 'pending', evidence: '', verified_by: null, verified_at: null },
                    );
                }

                // Security DoD if security agent is involved
                if (agents.includes('security')) {
                    dodItems.push(
                        { id: 'DOD-SEC-01', description: 'SECURITY_REPORT.md generado sin vulnerabilidades críticas sin resolver', responsible: 'security', priority: 'critical', status: 'pending', evidence: '', verified_by: null, verified_at: null },
                    );
                }

                // Feature DoD — one item per acceptance criterion
                (manifest.acceptance_criteria || []).forEach((criterion: string, i: number) => {
                    dodItems.push({
                        id: `DOD-FN-${String(i + 1).padStart(2, '0')}`,
                        description: criterion,
                        responsible: 'qa',
                        priority: 'high',
                        status: 'pending',
                        evidence: '',
                        verified_by: null,
                        verified_at: null,
                    });
                });

                // Build initial handshakes for all agents in this tier
                const artifactsMap: Record<string, string[]> = {
                    architect: ['API_CONTRACTS.json'],
                    dba: ['backend/prisma/schema.prisma'],
                    backend: ['shared/types.ts', 'docker-compose.yml', 'README.md', 'backend/src/index.ts'],
                    frontend: ['frontend/src/', 'frontend/package.json'],
                    devops: ['Dockerfile', 'DEVOPS_REPORT.md'],
                    qa: ['QA_REPORT.md'],
                    security: ['SECURITY_REPORT.md'],
                    auditor: ['AUDIT_REPORT.md'],
                };
                const handshakes: Record<string, any> = {
                    lead: {
                        done: true,
                        completed_at: new Date().toISOString(),
                        artifacts_delivered: ['PROJECT_MANIFEST.json', 'global_state.json', 'PROJECT_LOG.md'],
                        summary: `Tier ${tier} — [${agents.join(', ')}]`,
                        open_issues: [],
                    },
                };
                for (const agentId of agents) {
                    handshakes[agentId] = {
                        done: false,
                        artifacts_expected: artifactsMap[agentId] || [],
                        artifacts_delivered: [],
                        open_issues: [],
                    };
                }

                const globalState = {
                    request_id: requestId,
                    workspace: wsSlug,
                    title: manifest.title || description,
                    tier,
                    phase: 'coding',
                    dod: dodItems,
                    handshakes,
                    open_issues: [],
                    last_updated_by: 'lead',
                    last_updated_at: new Date().toISOString(),
                };

                await ws2.writeFile('global_state.json', JSON.stringify(globalState, null, 2));
                console.log(`[Lead] global_state.json initialized with ${dodItems.length} DoD items`);
            } catch (err) {
                console.warn(`[Lead] Could not initialize global_state.json: ${(err as Error).message}`);
            }

            console.log(`[Lead] Tier ${tier} — [${agents.join(' → ')}] — ${parsed.tier_reasoning?.substring(0, 100)}`);

            const baseInput = {
                original_request: description,
                workspace_slug: wsSlug,
                workspace_path: wsPath,
                manifest,
                tier,
            };

            // ── Build dependency DAG ─────────────────────────────────────────────
            const taskMap: Record<string, Record<string, unknown>> = {};
            const has = (id: string) => agents.includes(id);

            if (has('architect')) {
                const taskDesc = tasks['architect']
                    || `Diseña la arquitectura. Tier ${tier}. Lee PROJECT_MANIFEST.json del workspace.\n\nManifest:\n${JSON.stringify(manifest, null, 2)}`;
                taskMap['architect'] = await this.createPendingTask(
                    'architect', taskDesc, requestId,
                    { ...baseInput }, 'design', { depends_on: [] }
                );
            }

            if (has('dba')) {
                const deps: string[] = [];
                if (taskMap['architect']) deps.push(taskMap['architect'].id as string);
                const taskDesc = tasks['dba']
                    || `Diseña el esquema de base de datos. ORM: ${manifest.orm || 'Prisma'}. Lee PROJECT_MANIFEST.json y API_CONTRACTS.json del workspace.`;
                taskMap['dba'] = await this.createPendingTask(
                    'dba', taskDesc, requestId,
                    { ...baseInput }, 'design', { depends_on: deps }
                );
            }

            if (has('backend')) {
                const deps: string[] = [];
                if (taskMap['architect']) deps.push(taskMap['architect'].id as string);
                if (taskMap['dba']) deps.push(taskMap['dba'].id as string);
                const taskDesc = tasks['backend']
                    || `Implementa el backend completo. Lee PROJECT_MANIFEST.json y API_CONTRACTS.json del workspace.\nOBLIGATORIO PRIMERO: shared/types.ts\nOBLIGATORIO: docker-compose.yml en raíz, README.md en raíz.`;
                taskMap['backend'] = await this.createPendingTask(
                    'backend', taskDesc, requestId,
                    { ...baseInput }, 'code', { depends_on: deps }
                );
            }

            if (has('frontend')) {
                const deps: string[] = [];
                if (taskMap['architect']) deps.push(taskMap['architect'].id as string);
                if (taskMap['backend']) deps.push(taskMap['backend'].id as string);
                const taskDesc = tasks['frontend']
                    || `Implementa el frontend completo. Lee PROJECT_MANIFEST.json, API_CONTRACTS.json y shared/types.ts del workspace para tipos exactos.`;
                taskMap['frontend'] = await this.createPendingTask(
                    'frontend', taskDesc, requestId,
                    { ...baseInput }, 'code', { depends_on: deps }
                );
            }

            // ── QA: depends on code-producing agents (not review agents) ─────
            if (has('qa')) {
                const codeDeps: string[] = [];
                for (const id of ['architect', 'dba', 'backend', 'frontend']) {
                    if (taskMap[id]) codeDeps.push(taskMap[id].id as string);
                }
                const taskDesc = tasks['qa']
                    || `Audita el proyecto completo contra PROJECT_MANIFEST.json.\nVerifica: docker-compose.yml, README.md, coherencia de api_prefix, tipos compartidos.\nAcceptance criteria:\n${(manifest.acceptance_criteria || []).join('\n')}`;
                taskMap['qa'] = await this.createPendingTask(
                    'qa', taskDesc, requestId,
                    { ...baseInput, acceptance_criteria: manifest.acceptance_criteria || [] },
                    'review', { depends_on: codeDeps }
                );
            }

            // ── Security: static analysis after code is written ──────────────
            if (has('security')) {
                const codeDeps: string[] = [];
                for (const id of ['backend', 'frontend']) {
                    if (taskMap[id]) codeDeps.push(taskMap[id].id as string);
                }
                const taskDesc = tasks['security']
                    || `Realiza auditoría de seguridad OWASP Top 10. Lee código generado en backend/src/ y frontend/src/.\nAPI prefix: ${manifest.api_prefix || '/api'}. ORM: ${manifest.orm || 'Prisma'}.\nGenera SECURITY_REPORT.md. Crea revision tasks para hallazgos críticos y altos.`;
                taskMap['security'] = await this.createPendingTask(
                    'security', taskDesc, requestId,
                    { ...baseInput },
                    'review', { depends_on: codeDeps }
                );
            }

            // ── DevOps: Dockerfile after code agents finish ──────────────────
            if (has('devops')) {
                const devopsDeps: string[] = [];
                // Depend on all code-producing agents that exist in this tier
                for (const id of ['architect', 'backend', 'frontend']) {
                    if (taskMap[id]) devopsDeps.push(taskMap[id].id as string);
                }
                const isTier1 = tier === 1;
                const taskDesc = tasks['devops'] || (isTier1
                    ? `Genera Dockerfile multi-stage para Next.js en la raíz del workspace.
Lee los archivos existentes en frontend/ para saber el puerto y el comando de start.
OBLIGATORIO: el Dockerfile debe permitir: docker build -t app . && docker run -p 3000:3000 app
Si README.md no existe, créalo con instrucciones de setup y el comando docker run.
Genera DEVOPS_REPORT.md confirmando puerto y comando. workspace: ${wsSlug}`
                    : `Genera infraestructura completa de deployment para el proyecto.
Lee PROJECT_MANIFEST.json, package.json y código generado del workspace.
OBLIGATORIO: Dockerfile funcional en raíz + docker-compose.yml con todos los servicios.
También: .github/workflows/ci.yml, scripts/deploy.sh, Makefile.
Genera DEVOPS_REPORT.md con runbooks de deployment y rollback. workspace: ${wsSlug}`);
                taskMap['devops'] = await this.createPendingTask(
                    'devops', taskDesc, requestId,
                    { ...baseInput, tier },
                    'design', { depends_on: devopsDeps }
                );
            }

            // ── Auditor: compliance check LAST — after qa + security ──────────
            if (has('auditor')) {
                const auditDeps: string[] = [];
                for (const id of ['qa', 'security']) {
                    if (taskMap[id]) auditDeps.push(taskMap[id].id as string);
                }
                // If neither qa nor security ran, depend on all code agents
                if (auditDeps.length === 0) {
                    for (const id of ['backend', 'frontend']) {
                        if (taskMap[id]) auditDeps.push(taskMap[id].id as string);
                    }
                }
                const taskDesc = tasks['auditor']
                    || `Certifica cumplimiento empresarial del proyecto completo.\nLee PROJECT_MANIFEST.json, SECURITY_REPORT.md y QA_REPORT.md del workspace.\nVerifica que todas las features y acceptance_criteria están implementados.\nGenera AUDIT_REPORT.md con compliance score (0-100) y certificado APPROVED|CONDITIONAL|REJECTED.`;
                taskMap['auditor'] = await this.createPendingTask(
                    'auditor', taskDesc, requestId,
                    { ...baseInput },
                    'review', { depends_on: auditDeps }
                );
            }

            // ── Dispatch root tasks ───────────────────────────────────────────────
            for (const [agentId, t] of Object.entries(taskMap)) {
                const deps = (t.depends_on as string[]) || [];
                if (deps.length === 0) {
                    await this.dispatchTask(t, agentId);
                }
            }

            await RequestsRepo.updateStatus(requestId, 'in_progress', this.id);

            const plan = agents.join(' → ');
            const features = (manifest.features || []).slice(0, 4).join('; ');
            return `[Lead] Tier ${tier} — "${manifest.title || description}"\nPlan: ${plan}\nFeatures: ${features}`;

        } catch (err) {
            await RequestsRepo.updateStatus(requestId, 'done', this.id);
            return `[Lead] Error al crear tasks: ${(err as Error).message}`;
        }
    }
}
