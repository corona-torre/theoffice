import { NextRequest, NextResponse } from 'next/server';
import { verifyToken, getTokenFromRequest } from '@/lib/auth';

export async function middleware(req: NextRequest) {
    const { pathname } = req.nextUrl;

    // WebSocket no es responsabilidad del dashboard (va al orchestrator por Traefik)
    if (pathname === '/ws') {
        return new NextResponse(null, { status: 404 });
    }

    // Rutas públicas: login, auth API, assets estáticos
    const isPublic =
        pathname.startsWith('/login') ||
        pathname.startsWith('/api/auth/') ||
        pathname.startsWith('/_next') ||
        pathname === '/favicon.ico';

    if (isPublic) return NextResponse.next();

    const token = getTokenFromRequest(req);

    if (!token) {
        return NextResponse.redirect(new URL('/login', req.url));
    }

    const valid = await verifyToken(token);
    if (!valid) {
        const res = NextResponse.redirect(new URL('/login', req.url));
        res.cookies.delete('auth_token');
        return res;
    }

    return NextResponse.next();
}

export const config = {
    matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
