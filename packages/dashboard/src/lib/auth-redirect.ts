import { locales } from '@/i18n/config';
import { routing } from '@/i18n/routing';

export const DEFAULT_AUTH_REDIRECT_PATH = '/app';

export const KNOWN_OAUTH_CLIENT_NAMES: Record<string, string> = {
  muicv: 'MuiCV',
};

const PLACEHOLDER_ORIGIN = 'https://muirouter.invalid';
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/;
const ENCODED_PATH_SEPARATOR_PATTERN = /%2[fF]|%5[cC]/;

export interface OAuthAuthorizeContext {
  isOAuthAuthorize: boolean;
  clientName: string | null;
}

export function stripLocalePrefix(pathWithQuery: string): string {
  const parsed = new URL(pathWithQuery, PLACEHOLDER_ORIGIN);
  let pathname = parsed.pathname;

  for (const locale of locales) {
    if (pathname === `/${locale}`) {
      pathname = '/';
      break;
    }
    if (pathname.startsWith(`/${locale}/`)) {
      pathname = pathname.slice(locale.length + 1);
      break;
    }
  }

  return `${pathname}${parsed.search}${parsed.hash}`;
}

export function sanitizeAuthRedirectPath(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  if (CONTROL_CHARACTER_PATTERN.test(raw)) return null;

  const pathEnd = raw.search(/[?#]/);
  const rawPath = pathEnd === -1 ? raw : raw.slice(0, pathEnd);
  if (ENCODED_PATH_SEPARATOR_PATTERN.test(rawPath)) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw, PLACEHOLDER_ORIGIN);
  } catch {
    return null;
  }

  if (parsed.origin !== PLACEHOLDER_ORIGIN) return null;

  const normalized = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  const barePathname = new URL(stripLocalePrefix(normalized), PLACEHOLDER_ORIGIN).pathname;

  // 防止登录后再次跳回认证入口造成死循环。
  if (
    barePathname === '/login' ||
    barePathname.startsWith('/login/') ||
    barePathname === '/register' ||
    barePathname.startsWith('/register/')
  ) {
    return null;
  }

  return normalized;
}

export function localizePath(barePath: string, locale: string): string {
  if (locale === routing.defaultLocale && routing.localePrefix === 'as-needed') {
    return barePath;
  }
  return barePath === '/' ? `/${locale}` : `/${locale}${barePath}`;
}

export function resolveNextIntlRedirectPath(raw: string | null | undefined): string {
  const safe = sanitizeAuthRedirectPath(raw);
  if (!safe) return DEFAULT_AUTH_REDIRECT_PATH;
  return stripLocalePrefix(safe);
}

export function resolveBrowserRedirectPath(raw: string | null | undefined, locale: string): string {
  return localizePath(resolveNextIntlRedirectPath(raw), locale);
}

export function buildAuthPageHref(targetPath: '/login' | '/register', rawNext: string | null | undefined): string {
  const safe = sanitizeAuthRedirectPath(rawNext);
  if (!safe) return targetPath;
  return `${targetPath}?next=${encodeURIComponent(stripLocalePrefix(safe))}`;
}

export function getOAuthAuthorizeContext(rawNext: string | null | undefined): OAuthAuthorizeContext {
  const safe = sanitizeAuthRedirectPath(rawNext);
  if (!safe) {
    return { isOAuthAuthorize: false, clientName: null };
  }

  const parsed = new URL(stripLocalePrefix(safe), PLACEHOLDER_ORIGIN);
  if (parsed.pathname !== '/oauth/authorize') {
    return { isOAuthAuthorize: false, clientName: null };
  }

  const clientId = parsed.searchParams.get('client_id')?.trim().toLowerCase() ?? '';
  return {
    isOAuthAuthorize: true,
    clientName: KNOWN_OAUTH_CLIENT_NAMES[clientId] ?? null,
  };
}
