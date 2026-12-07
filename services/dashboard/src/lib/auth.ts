import { SignJWT, jwtVerify } from 'jose';
import { NextRequest } from 'next/server';

const getSecret = () => {
    const secret = process.env.AUTH_SECRET;
    if (!secret) throw new Error('AUTH_SECRET is not configured');
    return new TextEncoder().encode(secret);
};

export async function createToken(): Promise<string> {
    return new SignJWT({ role: 'coe' })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('7d')
        .sign(getSecret());
}

export async function verifyToken(token: string): Promise<boolean> {
    try {
        await jwtVerify(token, getSecret());
        return true;
    } catch {
        return false;
    }
}

export function getTokenFromRequest(req: NextRequest): string | undefined {
    return req.cookies.get('auth_token')?.value;
}
