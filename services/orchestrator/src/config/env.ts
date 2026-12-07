const REQUIRED_VARS = [
    'ANTHROPIC_API_KEY',
    'POSTGRES_HOST',
    'POSTGRES_USER',
    'POSTGRES_PASSWORD',
    'POSTGRES_DB',
    'REDIS_URL',
    'INTERNAL_API_KEY',
];

export function validateEnv(): void {
    const missing = REQUIRED_VARS.filter(v => !process.env[v]);

    if (missing.length > 0) {
        console.error('╔══════════════════════════════════════════════╗');
        console.error('║  FATAL: Missing required environment variables ║');
        console.error('╚══════════════════════════════════════════════╝');
        missing.forEach(v => console.error(`  ✗ ${v}`));
        console.error('\nSee .env.example for configuration reference.');
        process.exit(1);
    }

    // Optional but recommended
    if (!process.env.CONTEXT7_API_KEY) {
        console.warn('[Env] CONTEXT7_API_KEY not set — Context7 docs pre-warm disabled');
    } else {
        console.log('[Env] CONTEXT7_API_KEY present ✓');
    }

    console.log('[Env] All required variables present ✓');
}
