import { getToken } from 'next-auth/jwt';
import { NextResponse } from 'next/server';
import { traineeRouteAllowed } from './utils/crm/callRequests.mjs';

export default async function middleware(request) {
  const token = await getToken({ req: request });
  const path = request.nextUrl.pathname;
  if (token?.role === 'trainee' && !traineeRouteAllowed(path, request.method)) {
    if (path.startsWith('/api/crm/')) return NextResponse.json({ error: 'Стажеру доступні лише призначені запити.' }, { status: 403 });
    if (path === '/crm' || path.startsWith('/crm/')) return NextResponse.redirect(new URL('/crm/call-center', request.url));
  }
  if (!token && ['/properties/add', '/profile', '/properties/saved'].some(prefix => path.startsWith(prefix))) {
    const login = new URL('/api/auth/signin', request.url);
    login.searchParams.set('callbackUrl', request.url);
    return NextResponse.redirect(login);
  }
  return NextResponse.next();
}

// export const config = {
//    matcher: ['/properties/add', '/profile', 'properties/saved', '/messages']
// }
export const config = {
  matcher: ['/properties/add', '/profile', '/properties/saved', '/crm/:path*', '/api/crm/:path*'],
};
