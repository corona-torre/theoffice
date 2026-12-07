import { NextRequest, NextResponse } from 'next/server';
import { createToken } from '@/lib/auth';

export async function POST(req: NextRequest) {
    try {
        const { username, password } = await req.json();

        const validUser = username === process.env.COE_USERNAME;
        const validPass = password === process.env.COE_PASSWORD;

        if (!validUser || !validPass) {
            // Delay para dificultar brute force
            await new Promise(r => setTimeout(r, 500));
            return NextResponse.json({ error: 'Credenciales inválidas' }, { status: 401 });
        }

        const token = await createToken();

        const res = NextResponse.json({ ok: true });
        res.cookies.set('auth_token', token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            maxAge: 7 * 24 * 60 * 60, // 7 días
            path: '/',
        });
        return res;
    } catch {
        return NextResponse.json({ error: 'Error interno' }, { status: 500 });
    }
}
