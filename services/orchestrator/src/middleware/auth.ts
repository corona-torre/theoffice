import { Request, Response, NextFunction } from 'express';

const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY;

// Rutas públicas que no requieren autenticación
// /ws: el WebSocket solo emite eventos (read-only), no acepta comandos
const PUBLIC_PATHS = ['/api/health', '/ws'];

export function apiKeyAuth(req: Request, res: Response, next: NextFunction): void {
    if (PUBLIC_PATHS.some(p => req.path.startsWith(p))) {
        next();
        return;
    }

    if (!INTERNAL_API_KEY) {
        console.error('[Auth] INTERNAL_API_KEY not configured — rejecting request');
        res.status(503).json({ error: 'Service not properly configured' });
        return;
    }

    const providedKey = req.headers['x-api-key'];
    if (providedKey !== INTERNAL_API_KEY) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
    }

    next();
}
