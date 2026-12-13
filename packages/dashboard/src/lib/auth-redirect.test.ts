import { describe, expect, it } from 'vitest';
import {
  buildAuthPageHref,
  getOAuthAuthorizeContext,
  localizePath,
  resolveBrowserRedirectPath,
  resolveNextIntlRedirectPath,
  sanitizeAuthRedirectPath,
  stripLocalePrefix,
} from './auth-redirect';

const MUICV_OAUTH_NEXT =
  '/oauth/authorize?client_id=muicv&redirect_uri=https%3A%2F%2Fmuicv.com%2Fapi%2Fmuirouter%2Foauth%2Fcallback&state=abc&scope=balance%2Cllm&response_type=code';

describe('auth-redirect', () => {
  describe('sanitizeAuthRedirectPath', () => {
    it('允许站内合法相对路径及 OAuth 回调参数中的编码斜杠', () => {
      expect(sanitizeAuthRedirectPath(MUICV_OAUTH_NEXT)).toBe(MUICV_OAUTH_NEXT);
      expect(sanitizeAuthRedirectPath('/keys')).toBe('/keys');
      expect(sanitizeAuthRedirectPath('/usage?tab=daily#chart')).toBe('/usage?tab=daily#chart');
    });

    it('拒绝外链、协议相对路径、反斜杠、编码路径分隔符、控制字符及循环回跳', () => {
      expect(sanitizeAuthRedirectPath(null)).toBeNull();
      expect(sanitizeAuthRedirectPath(undefined)).toBeNull();
      expect(sanitizeAuthRedirectPath('')).toBeNull();
      expect(sanitizeAuthRedirectPath('https://evil.com')).toBeNull();
      expect(sanitizeAuthRedirectPath('//evil.com')).toBeNull();
      expect(sanitizeAuthRedirectPath('/\\evil.com')).toBeNull();
      expect(sanitizeAuthRedirectPath('/%2f/evil.com')).toBeNull();
      expect(sanitizeAuthRedirectPath('/%5Cevil.com')).toBeNull();
      expect(sanitizeAuthRedirectPath('javascript:alert(1)')).toBeNull();
      expect(sanitizeAuthRedirectPath('/app\r\nSet-Cookie: a=1')).toBeNull();
      expect(sanitizeAuthRedirectPath('/foo/../login')).toBeNull();
      expect(sanitizeAuthRedirectPath('/login')).toBeNull();
      expect(sanitizeAuthRedirectPath('/zh/login?x=1')).toBeNull();
      expect(sanitizeAuthRedirectPath('/register')).toBeNull();
      expect(sanitizeAuthRedirectPath('/zh/register/step2')).toBeNull();
    });
  });

  describe('stripLocalePrefix', () => {
    it('剥离已知 locale 前缀且不误伤相似前缀路径', () => {
      expect(stripLocalePrefix('/zh/oauth/authorize?client_id=muicv')).toBe('/oauth/authorize?client_id=muicv');
      expect(stripLocalePrefix('/en/keys#top')).toBe('/keys#top');
      expect(stripLocalePrefix('/zh')).toBe('/');
      expect(stripLocalePrefix('/zh-other/page')).toBe('/zh-other/page');
    });
  });

  describe('resolveNextIntlRedirectPath', () => {
    it('返回剥离 locale 前缀后的路径，非法值回落到 /app', () => {
      expect(resolveNextIntlRedirectPath(MUICV_OAUTH_NEXT)).toBe(MUICV_OAUTH_NEXT);
      expect(resolveNextIntlRedirectPath('/zh/oauth/authorize?client_id=muicv')).toBe(
        '/oauth/authorize?client_id=muicv',
      );
      expect(resolveNextIntlRedirectPath('/en/keys')).toBe('/keys');
      expect(resolveNextIntlRedirectPath('/zh-other')).toBe('/zh-other');
      expect(resolveNextIntlRedirectPath('https://evil.com')).toBe('/app');
      expect(resolveNextIntlRedirectPath(null)).toBe('/app');
    });
  });

  describe('resolveBrowserRedirectPath & localizePath', () => {
    it('按 locale 补齐前缀并避免重复拼接', () => {
      expect(localizePath('/app', 'en')).toBe('/app');
      expect(localizePath('/app', 'zh')).toBe('/zh/app');
      expect(localizePath('/', 'zh')).toBe('/zh');

      expect(resolveBrowserRedirectPath(MUICV_OAUTH_NEXT, 'en')).toBe(MUICV_OAUTH_NEXT);
      expect(resolveBrowserRedirectPath(MUICV_OAUTH_NEXT, 'zh')).toBe(`/zh${MUICV_OAUTH_NEXT}`);
      expect(resolveBrowserRedirectPath(`/zh${MUICV_OAUTH_NEXT}`, 'zh')).toBe(`/zh${MUICV_OAUTH_NEXT}`);
      expect(resolveBrowserRedirectPath('https://evil.com', 'en')).toBe('/app');
      expect(resolveBrowserRedirectPath('//evil.com', 'zh')).toBe('/zh/app');
    });
  });

  describe('buildAuthPageHref', () => {
    it('仅在 next 合法时拼接编码后的查询参数', () => {
      expect(buildAuthPageHref('/register', MUICV_OAUTH_NEXT)).toBe(
        `/register?next=${encodeURIComponent(MUICV_OAUTH_NEXT)}`,
      );
      expect(buildAuthPageHref('/login', '/zh/oauth/authorize?client_id=muicv')).toBe(
        `/login?next=${encodeURIComponent('/oauth/authorize?client_id=muicv')}`,
      );
      expect(buildAuthPageHref('/login', null)).toBe('/login');
      expect(buildAuthPageHref('/register', 'https://evil.com')).toBe('/register');
    });
  });

  describe('getOAuthAuthorizeContext', () => {
    it('识别 OAuth 授权跳转及已知客户端名称', () => {
      expect(getOAuthAuthorizeContext(MUICV_OAUTH_NEXT)).toEqual({
        isOAuthAuthorize: true,
        clientName: 'MuiCV',
      });
      expect(getOAuthAuthorizeContext('/zh/oauth/authorize?client_id=MUICV')).toEqual({
        isOAuthAuthorize: true,
        clientName: 'MuiCV',
      });
      expect(getOAuthAuthorizeContext('/oauth/authorize?client_id=evil')).toEqual({
        isOAuthAuthorize: true,
        clientName: null,
      });
      expect(getOAuthAuthorizeContext('/keys')).toEqual({
        isOAuthAuthorize: false,
        clientName: null,
      });
      expect(getOAuthAuthorizeContext('https://evil.com/oauth/authorize?client_id=muicv')).toEqual({
        isOAuthAuthorize: false,
        clientName: null,
      });
    });
  });
});
