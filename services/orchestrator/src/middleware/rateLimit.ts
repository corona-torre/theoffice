import { Request, Response, NextFunction } from 'express';

interface RateLimitEntry {
    count: number;
    resetAt: number;
}

const store = new Map<string, RateLimitEntry>();

// Limpiar entradas expiradas cada 5 minutos
setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store.entries()) {
        if (now > entry.resetAt) store.delete(key);
    }
}, 5 * 60 * 1000);

export function rateLimiter(maxRequests: number, windowMs: number) {
    return (req: Request, res: Response, next: NextFunction): void => {
        // Solo limitar el endpoint de creación de requests (el costoso)
        if (req.path !== '/api/requests' || req.method !== 'POST') {
            next();
            return;
        }

        const ip = req.ip || req.socket.remoteAddress || 'unknown';
        const now = Date.now();
        const entry = store.get(ip);

        if (!entry || now > entry.resetAt) {
            store.set(ip, { count: 1, resetAt: now + windowMs });
            next();
            return;
        }

        entry.count++;
        if (entry.count > maxRequests) {
            const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
            res.setHeader('Retry-After', retryAfter);
            res.status(429).json({
                error: 'Too many requests',
                retry_after_seconds: retryAfter,
            });
            return;
        }

        next();
    };
}
