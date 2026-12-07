import fs from 'fs/promises';
import path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

const WORKSPACES_ROOT = '/opt/theoffice/workspaces';

// Generate a URL-safe slug from a free-text description
export function slugify(text: string, shortId: string): string {
    const words = text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, '')
        .trim()
        .split(/\s+/)
        .slice(0, 5)
        .join('-');
    return `${words}-${shortId}`.replace(/-+/g, '-').substring(0, 60);
}

export class Workspace {
    readonly slug: string;
    readonly root: string;

    constructor(slug: string) {
        this.slug = slug;
        this.root = path.join(WORKSPACES_ROOT, slug);
    }

    /** Create the workspace directory */
    async init(): Promise<void> {
        await fs.mkdir(this.root, { recursive: true });
        console.log(`[Workspace] Created: ${this.root}`);
    }

    /** Write a file relative to the workspace root. Creates parent dirs automatically. */
    async writeFile(relPath: string, content: string): Promise<void> {
        // Security: prevent path traversal
        const abs = path.resolve(this.root, relPath);
        if (!abs.startsWith(this.root)) {
            throw new Error(`Path traversal blocked: ${relPath}`);
        }
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content, 'utf8');
    }

    /** Read a file relative to the workspace root */
    async readFile(relPath: string): Promise<string> {
        const abs = path.resolve(this.root, relPath);
        if (!abs.startsWith(this.root)) {
            throw new Error(`Path traversal blocked: ${relPath}`);
        }
        return fs.readFile(abs, 'utf8');
    }

    /** List all files recursively in the workspace */
    async listFiles(subdir = ''): Promise<string[]> {
        const dir = subdir ? path.join(this.root, subdir) : this.root;
        const results: string[] = [];
        const walk = async (current: string) => {
            let entries: import('fs').Dirent[];
            try {
                entries = await fs.readdir(current, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                const full = path.join(current, entry.name);
                if (entry.isDirectory()) {
                    await walk(full);
                } else {
                    results.push(path.relative(this.root, full));
                }
            }
        };
        await walk(dir);
        return results;
    }

    /**
     * Run a shell command inside the workspace directory.
     * Hard timeout of 30s. Only use for safe build/lint/test commands.
     */
    async run(cmd: string): Promise<{ stdout: string; stderr: string; exitCode: number }> {
        try {
            const { stdout, stderr } = await execAsync(cmd, {
                cwd: this.root,
                timeout: 30_000,
                env: { ...process.env, HOME: this.root },
            });
            return { stdout, stderr, exitCode: 0 };
        } catch (err: any) {
            return {
                stdout: err.stdout || '',
                stderr: err.stderr || err.message,
                exitCode: err.code ?? 1,
            };
        }
    }

    /** Absolute path for display purposes */
    get displayPath(): string {
        return this.root;
    }

    /**
     * Initialize git repo in workspace (idempotent).
     * Called once when workspace is created.
     */
    async gitInit(): Promise<void> {
        try {
            await execAsync('git init && git config user.email "agents@theoffice.local" && git config user.name "TheOffice"', {
                cwd: this.root,
                timeout: 10_000,
                env: { ...process.env, HOME: this.root, GIT_CONFIG_NOSYSTEM: '1' },
            });

            // Create initial .gitignore
            await this.writeFile('.gitignore', 'node_modules/\n.env\n*.log\n.DS_Store\n');

            await execAsync('git add -A && git commit -m "chore: workspace initialized" --allow-empty', {
                cwd: this.root,
                timeout: 10_000,
                env: { ...process.env, HOME: this.root, GIT_AUTHOR_NAME: 'TheOffice', GIT_AUTHOR_EMAIL: 'agents@theoffice.local', GIT_COMMITTER_NAME: 'TheOffice', GIT_COMMITTER_EMAIL: 'agents@theoffice.local', GIT_CONFIG_NOSYSTEM: '1' },
            });
        } catch { /* non-critical — workspace still works without git */ }
    }

    /**
     * Commit all changes in the workspace attributed to a specific agent.
     * Called after each agent writes its files.
     */
    async gitCommit(agentId: string, message: string): Promise<void> {
        try {
            const gitEnv = {
                ...process.env,
                HOME: this.root,
                GIT_AUTHOR_NAME: agentId,
                GIT_AUTHOR_EMAIL: `${agentId}@theoffice.local`,
                GIT_COMMITTER_NAME: 'TheOffice CI',
                GIT_COMMITTER_EMAIL: 'ci@theoffice.local',
                GIT_CONFIG_NOSYSTEM: '1',
            };
            const { stderr } = await execAsync('git add -A', { cwd: this.root, timeout: 10_000, env: gitEnv });
            if (stderr && stderr.includes('error')) return;

            await execAsync(
                `git commit -m "${message.replace(/"/g, "'")}" --allow-empty`,
                { cwd: this.root, timeout: 10_000, env: gitEnv },
            );
        } catch { /* non-critical */ }
    }

    /** Get short git log for display */
    async gitLog(lines = 10): Promise<string> {
        try {
            const { stdout } = await execAsync(
                `git log --oneline -${lines} 2>/dev/null || echo 'No commits yet'`,
                { cwd: this.root, timeout: 5_000, env: { ...process.env, HOME: this.root, GIT_CONFIG_NOSYSTEM: '1' } },
            );
            return stdout.trim();
        } catch { return 'git log unavailable'; }
    }
}

/** Get or create a workspace by slug */
export function getWorkspace(slug: string): Workspace {
    return new Workspace(slug);
}
