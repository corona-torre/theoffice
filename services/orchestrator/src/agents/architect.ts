import { BaseAgent } from './base-agent';
import { getWorkspace } from '../tools/workspace';

export class ArchitectAgent extends BaseAgent {
    constructor() {
        super('architect');
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const wsSlug = (inputData?.workspace_slug as string) || '';
        const workspacePath = (inputData?.workspace_path as string) || 'workspace';
        const tier = (inputData?.tier as number) || 3;

        // ── Read PROJECT_MANIFEST.json from workspace (source of truth) ──────────
        let manifest: Record<string, any> = (inputData?.manifest as Record<string, any>) || {};
        try {
            const ws = getWorkspace(wsSlug);
            const raw = await ws.readFile('PROJECT_MANIFEST.json');
            manifest = JSON.parse(raw);
            console.log(`[Architect] Read PROJECT_MANIFEST.json from workspace`);
        } catch {
            console.warn(`[Architect] Could not read PROJECT_MANIFEST.json — using task input_data`);
        }

        const apiPrefix = manifest.api_prefix || '/api';
        const orm = manifest.orm || (manifest.tech_stack?.orm) || 'Prisma';
        const title = manifest.title || description;
        const features = (manifest.features || []).join('\n- ');
        const entities = (manifest.acceptance_criteria || []).join('\n- ');
        const isTier2 = tier <= 2;

        const docsRequired = isTier2
            ? `Genera EXACTAMENTE 2 archivos de documentación (scope proporcional al proyecto):
1. docs/API_CONTRACTS.md — endpoints legibles con ejemplos de request/response
2. docs/PROJECT_STRUCTURE.md — estructura de carpetas exacta, variables de entorno, scripts npm`
            : `Genera EXACTAMENTE 4 archivos de documentación:
1. docs/ARCHITECTURE.md — diagrama ASCII del sistema, componentes, flujo de datos end-to-end
2. docs/API_CONTRACTS.md — endpoints legibles con ejemplos completos de request/response
3. docs/DATA_MODELS.md — entidades, relaciones, índices, estrategia de soft-delete
4. docs/PROJECT_STRUCTURE.md — estructura exacta de carpetas, variables de entorno, scripts npm`;

        const prompt = `
Eres el Arquitecto de Sistemas. Tu output es la fuente de verdad técnica para todo el equipo.
Los nombres de campos, rutas, y tipos que definas aquí son usados VERBATIM por Backend y Frontend.

## Project Manifest (fuente de verdad del PM):
Título: ${title}
Objetivo: ${manifest.objective || description}
API Prefix: ${apiPrefix}  ← FIJO. No cambiar nunca.
ORM: ${orm}  ← FIJO. No cambiar nunca.
Features:
- ${features}
Workspace: ${workspacePath}/

## TU ENTREGA — DOS PARTES CRÍTICAS:

### PARTE 1: API_CONTRACTS.json (MACHINE-READABLE — LO MÁS IMPORTANTE)
Este JSON es leído DIRECTAMENTE por Backend y Frontend para implementar.
Debe ser 100% exacto, sin ambigüedades.

Estructura requerida:
{
  "api_prefix": "${apiPrefix}",
  "endpoints": [
    {
      "method": "GET",
      "path": "${apiPrefix}/products",
      "auth": "none",
      "description": "Lista todos los productos visibles",
      "query_params": { "category": "string?", "page": "number?", "limit": "number?" },
      "response": { "products": "Product[]", "total": "number", "page": "number", "totalPages": "number" },
      "errors": [{ "code": 404, "message": "Not found" }, { "code": 500, "message": "Internal error" }]
    }
  ],
  "types": {
    "Product": {
      "id": "string",
      "name": "string",
      "description": "string | null",
      "price": "number",
      "originalPrice": "number | null",
      "category": "string",
      "imageUrl": "string | null",
      "badge": "string | null",
      "isVisible": "boolean",
      "createdAt": "string",
      "updatedAt": "string"
    }
  }
}

REGLAS de API_CONTRACTS.json:
- TODOS los campos en camelCase (createdAt, originalPrice, imageUrl — NO created_at)
- Todos los paths usan "${apiPrefix}" exactamente — sin excepción
- Los tipos son strings TypeScript válidos ("string", "number", "boolean", "string | null", "Product[]")
- Cubre TODOS los endpoints que el backend necesita implementar

### PARTE 2: Documentación legible
${docsRequired}

IMPORTANTE: En docs/API_CONTRACTS.md, confirmar explícitamente:
"API prefix vinculante: ${apiPrefix} — todos los endpoints usan este prefijo exacto."

Responde en JSON válido (sin markdown):
{
  "architecture_summary": "resumen ejecutivo de 2-3 párrafos",
  "api_prefix": "${apiPrefix}",
  "tech_stack": {
    "frontend": ["Next.js 14", "TypeScript strict", "Tailwind CSS"],
    "backend": ["Node.js 20", "Express 4", "TypeScript strict", "${orm}"],
    "database": ["PostgreSQL 16"],
    "infra": ["Docker Compose"]
  },
  "api_endpoints": [
    { "method": "GET", "path": "${apiPrefix}/...", "description": "...", "response": {...} }
  ],
  "typescript_types": {
    "EntityName": { "fieldName": "TypeScript type string" }
  },
  "files": [
    {
      "path": "API_CONTRACTS.json",
      "content": "{ \\"api_prefix\\": \\"${apiPrefix}\\", \\"endpoints\\": [...], \\"types\\": {...} }"
    },
    { "path": "docs/API_CONTRACTS.md", "content": "# API Contracts\\n\\nAPI prefix vinculante: ${apiPrefix}\\n\\n..." }
  ]
}
`;

        let parsed: any;
        try {
            parsed = await this.thinkJSON<any>(prompt, ['architecture_summary', 'files']);
        } catch {
            const response = await this.think(`${prompt}\n\nIMPORTANTE: Responde SOLO en JSON puro, sin ningún texto antes o después.`);
            parsed = { files: this.extractFilesFromResponse(response.content) };
        }

        const files: Array<{ path: string; content: string }> = parsed.files || [];

        // ── Ensure API_CONTRACTS.json is present and valid ────────────────────────
        const contractsFileIdx = files.findIndex(f => f.path === 'API_CONTRACTS.json');
        if (contractsFileIdx < 0 && (parsed.api_endpoints || parsed.typescript_types)) {
            const contracts = {
                api_prefix: parsed.api_prefix || apiPrefix,
                endpoints: parsed.api_endpoints || [],
                types: parsed.typescript_types || {},
            };
            files.unshift({
                path: 'API_CONTRACTS.json',
                content: JSON.stringify(contracts, null, 2),
            });
        } else if (contractsFileIdx >= 0) {
            // Validate that the content is parseable JSON
            try {
                const content = files[contractsFileIdx].content;
                JSON.parse(content); // validate
            } catch {
                // Replace with structured version from parsed fields
                const contracts = {
                    api_prefix: parsed.api_prefix || apiPrefix,
                    endpoints: parsed.api_endpoints || [],
                    types: parsed.typescript_types || {},
                };
                files[contractsFileIdx].content = JSON.stringify(contracts, null, 2);
            }
        }

        const written = await this.writeWorkspaceFiles(task, { files });
        console.log(`[Architect] Wrote ${written.length} files — API_CONTRACTS.json: ${written.includes('API_CONTRACTS.json') ? '✓' : '✗'}`);

        return JSON.stringify({
            architecture_summary: parsed.architecture_summary,
            api_prefix: parsed.api_prefix || apiPrefix,
            tech_stack: parsed.tech_stack,
            api_endpoints: parsed.api_endpoints,
            typescript_types: parsed.typescript_types,
            files_written: written,
        });
    }
}
