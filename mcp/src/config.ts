import { createHash } from 'node:crypto';

export type BasicAuthMode = 'off' | 'api_key' | 'password' | 'both';

export interface Config {
  publicUrl: URL;
  resourceUrl: URL;
  allowedOrigins: string[];
  pbInternalUrl: string;
  dbPath: string;
  secretKey: Buffer;
  apiKeyPepper: string;
  basicAuth: BasicAuthMode;
  trustProxy: boolean;
  keyPrefix: string;
  enableDcr: boolean;
  enableCimd: boolean;
  cimdAllowedDomains: string[];
  accessTokenTtl: number;
  refreshTokenTtl: number;
  auditRetentionDays: number;
  port: number;
}

function env(name: string, fallback = ''): string {
  return (process.env[name] ?? fallback).trim();
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = env(name).toLowerCase();
  if (!raw) return fallback;
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

function intEnv(name: string, fallback: number): number {
  const raw = Number.parseInt(env(name), 10);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function normalizeOrigin(value: string): string {
  return new URL(value).origin;
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const publicRaw = (source.MCP_PUBLIC_URL || 'http://localhost:3000').trim();
  const publicUrl = new URL(publicRaw);
  if (publicUrl.protocol !== 'https:' && publicUrl.hostname !== 'localhost' && publicUrl.hostname !== '127.0.0.1') {
    throw new Error('MCP_PUBLIC_URL must use https outside localhost');
  }

  const resourceRaw = (source.MCP_RESOURCE_URL || '').trim();
  const resourceUrl = resourceRaw ? new URL(resourceRaw) : new URL('/mcp', publicUrl);

  const secret = (source.MCP_SECRET_KEY || '').trim();
  if (!secret) throw new Error('MCP_SECRET_KEY is required');
  const secretKey = secret.length === 32 ? Buffer.from(secret, 'utf8') : createHash('sha256').update(secret).digest();

  const pepper = (source.MCP_API_KEY_PEPPER || '').trim();
  if (!pepper) throw new Error('MCP_API_KEY_PEPPER is required');

  const basicAuth = ((source.MCP_BASIC_AUTH || 'api_key').trim().toLowerCase() || 'api_key') as BasicAuthMode;
  if (!['off', 'api_key', 'password', 'both'].includes(basicAuth)) {
    throw new Error('MCP_BASIC_AUTH must be off, api_key, password or both');
  }

  const allowedOrigins = (source.MCP_ALLOWED_ORIGINS || publicUrl.origin)
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .map(normalizeOrigin);

  const keyPrefix = (source.MCP_KEY_PREFIX || 'ryni').trim().toLowerCase();
  if (!/^[a-z0-9]{2,24}$/.test(keyPrefix)) {
    throw new Error('MCP_KEY_PREFIX must be 2-24 lowercase alphanumeric characters');
  }

  return {
    publicUrl,
    resourceUrl,
    allowedOrigins,
    pbInternalUrl: (source.PB_INTERNAL_URL || 'http://localhost:8090').replace(/\/+$/, ''),
    dbPath: source.MCP_DB_PATH || 'mcp.db',
    secretKey,
    apiKeyPepper: pepper,
    basicAuth,
    trustProxy: boolEnv('MCP_TRUST_PROXY', false),
    keyPrefix,
    enableDcr: boolEnv('MCP_ENABLE_DCR', true),
    enableCimd: boolEnv('MCP_ENABLE_CIMD', true),
    cimdAllowedDomains: (source.MCP_CIMD_ALLOWED_DOMAINS || '')
      .split(',')
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean),
    accessTokenTtl: intEnv('MCP_TOKEN_TTL', 3600),
    refreshTokenTtl: intEnv('MCP_REFRESH_TTL', 60 * 60 * 24 * 14),
    auditRetentionDays: intEnv('MCP_AUDIT_RETENTION_DAYS', 90),
    port: intEnv('PORT', 3000),
  };
}
