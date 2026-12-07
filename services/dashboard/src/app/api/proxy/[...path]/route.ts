import { NextRequest, NextResponse } from 'next/server';
import { verifyToken, getTokenFromRequest } from '@/lib/auth';

const ORCHESTRATOR_URL = process.env.ORCHESTRATOR_URL || 'http://orchestrator:3001';
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || '';

async function proxy(req: NextRequest, params: { path: string[] }) {
    // Verificar sesión del COE
    const token = getTokenFromRequest(req);
    if (!token || !(await verifyToken(token))) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // params.path already contains the full path segments (e.g. ['api','agents'])
    // so we forward as-is without prepending /api again
    const path = params.path.join('/');
    const targetUrl = `${ORCHESTRATOR_URL}/${path}${req.nextUrl.search}`;

    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-API-Key': INTERNAL_API_KEY,
    };

    let body: string | undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        body = await req.text();
    }

    const upstream = await fetch(targetUrl, {
        method: req.method,
        headers,
        body,
    });

    const data = await upstream.text();
    return new NextResponse(data, {
        status: upstream.status,
        headers: { 'Content-Type': 'application/json' },
    });
}

export const GET = (req: NextRequest, ctx: { params: { path: string[] } }) => proxy(req, ctx.params);
export const POST = (req: NextRequest, ctx: { params: { path: string[] } }) => proxy(req, ctx.params);
export const PUT = (req: NextRequest, ctx: { params: { path: string[] } }) => proxy(req, ctx.params);
export const DELETE = (req: NextRequest, ctx: { params: { path: string[] } }) => proxy(req, ctx.params);
