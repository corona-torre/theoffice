import { BaseAgent } from './base-agent';
import { getWorkspace } from '../tools/workspace';

export class DBAAgent extends BaseAgent {
    constructor() {
        super('dba');
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const wsSlug = (inputData?.workspace_slug as string) || '';
        const workspacePath = (inputData?.workspace_path as string) || 'workspace';

        // ── Read PROJECT_MANIFEST.json (source of truth for ORM choice) ──────────
        let manifest: Record<string, any> = (inputData?.manifest as Record<string, any>) || {};
        let contracts: Record<string, any> = {};
        const ws = getWorkspace(wsSlug);
        try {
            const raw = await ws.readFile('PROJECT_MANIFEST.json');
            manifest = JSON.parse(raw);
            console.log(`[DBA] Read PROJECT_MANIFEST.json`);
        } catch {
            console.warn(`[DBA] Could not read PROJECT_MANIFEST.json`);
        }
        try {
            const raw = await ws.readFile('API_CONTRACTS.json');
            contracts = JSON.parse(raw);
            console.log(`[DBA] Read API_CONTRACTS.json`);
        } catch {
            console.warn(`[DBA] Could not read API_CONTRACTS.json — will infer from manifest`);
        }

        const orm = manifest.orm || 'Prisma';
        const fieldNaming = manifest.field_naming || 'camelCase';
        const title = manifest.title || description;
        const types = contracts.types || {};
        const typesContext = Object.keys(types).length > 0
            ? `\nEntidades definidas en API_CONTRACTS.json (usa estos campos EXACTOS):\n${JSON.stringify(types, null, 2)}`
            : '';

        const isPrisma = orm.toLowerCase().includes('prisma');

        // ── Prisma schema generation ───────────────────────────────────────────────
        const prismaPrompt = `
Eres un DBA senior especializado en Prisma ORM.
El manifest del proyecto especifica ORM = Prisma. GENERA SOLO Prisma. NO generes SQL raw.

## Proyecto: ${title}
## Workspace: ${workspacePath}/
${typesContext}

## TU ENTREGA — Solo archivos Prisma:

### 1. backend/prisma/schema.prisma
- datasource db: provider = "postgresql", url = env("DATABASE_URL")
- generator client: provider = "prisma-client-js"
- Un model por entidad del proyecto
- TODOS los campos en camelCase (Prisma los mapea automáticamente a snake_case en DB)
- PKs: id String @id @default(cuid()) — o uuid() si el proyecto lo especifica
- Timestamps: createdAt DateTime @default(now()), updatedAt DateTime @updatedAt
- Constraints y relaciones correctas
- @map y @@map si necesitas controlar nombres de columnas en DB

### 2. backend/prisma/seed.ts
- Script de seed con datos de prueba realistas (mínimo 5-10 registros)
- Usa prisma.$executeRaw o prisma.entity.createMany

### 3. db/schema.md
- Documentación del esquema: ERD en texto, descripción de cada model, índices importantes

IMPORTANTE: El campo naming en Prisma sigue camelCase. Prisma genera los getters camelCase
que el backend usa directamente. El frontend consume los mismos nombres via shared/types.ts.

Responde en JSON válido:
{
  "schema_design": "descripción de decisiones de diseño",
  "models": ["Model1", "Model2"],
  "files": [
    { "path": "backend/prisma/schema.prisma", "content": "// Prisma schema\\n\\ndatasource db {\\n..." },
    { "path": "backend/prisma/seed.ts", "content": "import { PrismaClient } from '@prisma/client'\\n..." },
    { "path": "db/schema.md", "content": "# Schema\\n\\n..." }
  ]
}
`;

        // ── Raw SQL generation ─────────────────────────────────────────────────────
        const sqlPrompt = `
Eres un DBA senior especializado en PostgreSQL.
El manifest del proyecto especifica ORM = raw SQL. GENERA SOLO SQL. NO generes Prisma schema.

## Proyecto: ${title}
## Workspace: ${workspacePath}/
${typesContext}

## TU ENTREGA — Solo archivos SQL:

### 1. db/migrations/001_init.sql
- Migración inicial idempotente (IF NOT EXISTS)
- UUIDs como PKs: gen_random_uuid()
- Timestamps: created_at, updated_at con trigger de auto-update
- Índices estratégicos para las queries más frecuentes
- Foreign keys con ON DELETE apropiado
- CHECK constraints para valores válidos
- BEGIN/COMMIT transaction

### 2. db/migrations/002_seeds.sql
- Datos semilla realistas (mínimo 5-10 registros)
- INSERT INTO ... ON CONFLICT DO NOTHING (idempotente)

### 3. db/schema.md
- ERD en texto, descripción de cada tabla, índices

Responde en JSON válido:
{
  "schema_design": "descripción de decisiones de diseño",
  "tables": ["tabla1", "tabla2"],
  "files": [
    { "path": "db/migrations/001_init.sql", "content": "BEGIN;\\n\\n-- Tables\\n..." },
    { "path": "db/migrations/002_seeds.sql", "content": "BEGIN;\\n\\n-- Seeds\\n..." },
    { "path": "db/schema.md", "content": "# Schema\\n\\n..." }
  ]
}
`;

        const prompt = isPrisma ? prismaPrompt : sqlPrompt;
        console.log(`[DBA] ORM strategy: ${isPrisma ? 'Prisma' : 'raw SQL'}`);

        let parsed: any;
        try {
            parsed = await this.thinkJSON<any>(prompt, ['schema_design', 'files']);
        } catch {
            const response = await this.think(`${prompt}\n\nIMPORTANTE: Responde SOLO en JSON puro.`);
            parsed = { files: this.extractFilesFromResponse(response.content) };
        }

        const written = await this.writeWorkspaceFiles(task, parsed);
        console.log(`[DBA] Wrote ${written.length} files (${isPrisma ? 'Prisma' : 'raw SQL'} strategy)`);

        return JSON.stringify({
            schema_design: parsed.schema_design || `Esquema ${isPrisma ? 'Prisma' : 'SQL'} generado`,
            orm_strategy: isPrisma ? 'prisma' : 'raw_sql',
            models: parsed.models || parsed.tables || [],
            files_written: written,
        });
    }
}
