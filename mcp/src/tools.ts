import { randomBytes } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { z } from 'zod';
import type { Database } from './db.js';
import type { PbSession } from './pb-session.js';
import { PbError } from './pb.js';
import { ToolError, ValidationError } from './errors.js';
import { hasScope } from './auth.js';

const SITE_ID = /^[a-z0-9]{15}$/;
const MAX_RANGE_DAYS = 366;

interface ToolDeps {
  db: Database;
  pb: PbSession;
}

interface ToolContext {
  extra: any;
  userId: string;
  auth: AuthInfo;
}

function ok(data: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

function fail(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

function context(extra: any): ToolContext {
  const auth = extra?.authInfo as AuthInfo | undefined;
  const userId = (auth?.extra?.userId as string | undefined) || (auth as any)?.userId;
  if (!auth || !userId) throw new ToolError('not authenticated');
  return { extra, userId, auth };
}

function requireScope(ctx: ToolContext, scope: string): void {
  if (!hasScope(ctx.auth, scope)) {
    throw new ToolError(`missing required scope: ${scope}`);
  }
}

function allowedSiteIds(ctx: ToolContext): string[] | null {
  const value = ctx.auth.extra?.siteIds;
  return Array.isArray(value) ? value.map(String) : null;
}

function requireSiteAccess(ctx: ToolContext, siteId: string): void {
  if (!SITE_ID.test(siteId)) throw new ValidationError('invalid site id');
  const allowed = allowedSiteIds(ctx);
  if (allowed && !allowed.includes(siteId)) {
    throw new ToolError('this API key is not allowed to access that site');
  }
}

function parseDate(value: string | undefined, fallback: Date, label: string): Date {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ValidationError(`${label} must be an ISO date`);
  return date;
}

function range(fromRaw: string | undefined, toRaw: string | undefined): { from: string; to: string } {
  const to = parseDate(toRaw, new Date(), 'to');
  const from = parseDate(fromRaw, new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000), 'from');
  if (from >= to) throw new ValidationError('from must be before to');
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 24 * 60 * 60 * 1000) {
    throw new ValidationError(`range must be at most ${MAX_RANGE_DAYS} days`);
  }
  return { from: from.toISOString(), to: to.toISOString() };
}

function siteIdFrom(value: string): string {
  if (!SITE_ID.test(value)) throw new ValidationError('invalid site id');
  return value;
}

function recordFrom<T>(value: unknown): T {
  return value as T;
}

export const READ_TOOLS = new Set([
  'sites_list', 'sites_get', 'stats_visitors', 'stats_live',
  'telemetry_stats', 'telemetry_instances', 'telemetry_instance',
]);

export async function postReadEvent(
  pb: Pick<PbSession, 'request'>,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
  siteId?: string,
): Promise<void> {
  const candidate = siteId ?? (typeof args?.site_id === 'string' ? args.site_id : undefined);
  const site = candidate && SITE_ID.test(candidate) ? candidate : '';
  await pb.request(userId, '/api/ryni/activity', {
    method: 'POST',
    body: JSON.stringify({
      action: `mcp.${tool}`, source: 'mcp', site,
      target_id: site, target_label: '', changes: [],
      metadata: { tool },
    }),
  });
}

function audit(
  deps: ToolDeps,
  ctx: ToolContext,
  tool: string,
  args: unknown,
  status: 'ok' | 'error',
  started: number,
  error?: unknown,
): void {
  try {
    deps.db
      .prepare(
        `INSERT INTO audit_log
          (ts, user_id, auth_method, client_id, tool, args, status, error, duration_ms, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        new Date().toISOString(),
        ctx.userId,
        String(ctx.auth.extra?.authMethod || 'unknown'),
        ctx.auth.clientId,
        tool,
        JSON.stringify(args).slice(0, 2000),
        status,
        error instanceof Error ? error.message.slice(0, 500) : null,
        Date.now() - started,
        ctx.extra?.sessionId || null,
      );
  } catch {
    // Auditing must never break a tool call.
  }
}

async function run(
  deps: ToolDeps,
  extra: any,
  tool: string,
  args: unknown,
  fn: (ctx: ToolContext) => Promise<Record<string, unknown>>,
) {
  const started = Date.now();
  let ctx: ToolContext;
  try {
    ctx = context(extra);
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'not authenticated');
  }
  try {
    const result = await fn(ctx);
    audit(deps, ctx, tool, args, 'ok', started);
    if (READ_TOOLS.has(tool)) {
      const siteId = typeof (args as any)?.site_id === 'string' ? (args as any).site_id : undefined;
      try {
        await postReadEvent(deps.pb, ctx.userId, tool, args as Record<string, unknown>, siteId);
      } catch {
        // never break the tool
      }
    }
    return ok(result);
  } catch (error) {
    audit(deps, ctx, tool, args, 'error', started, error);
    if (error instanceof PbError) {
      return fail(`PocketBase: ${error.message} (${error.status})`);
    }
    return fail(error instanceof Error ? error.message : 'tool failed');
  }
}

export function registerTools(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    'sites_list',
    {
      description: 'List websites and applications visible to the signed-in user.',
      inputSchema: {
        page: z.number().int().min(1).max(1000).optional().describe('Page number, default 1'),
        per_page: z.number().int().min(1).max(100).optional().describe('Items per page, default 50'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { page?: number; per_page?: number }, extra: any) =>
      run(deps, extra, 'sites_list', args, async (ctx) => {
        requireScope(ctx, 'mcp:read');
        const page = args.page ?? 1;
        const perPage = args.per_page ?? 50;
        const response = recordFrom<{ items?: Array<Record<string, unknown>>; totalItems?: number }>(
          await deps.pb.request(ctx.userId, `/api/collections/sites/records?page=${page}&perPage=${perPage}&sort=-created`),
        );
        const allowed = allowedSiteIds(ctx);
        const items = (response.items || []).filter((site) => !allowed || allowed.includes(String(site.id)));
        return { page, per_page: perPage, totalItems: allowed ? items.length : response.totalItems || items.length, sites: items };
      }),
  );

  server.registerTool(
    'sites_get',
    {
      description: 'Read the configuration of one site.',
      inputSchema: { site_id: z.string().describe('PocketBase site id') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { site_id: string }, extra: any) =>
      run(deps, extra, 'sites_get', args, async (ctx) => {
        requireScope(ctx, 'mcp:read');
        const siteId = siteIdFrom(args.site_id);
        requireSiteAccess(ctx, siteId);
        const site = await deps.pb.request(ctx.userId, `/api/collections/sites/records/${siteId}`);
        return { site };
      }),
  );

  server.registerTool(
    'sites_create',
    {
      description: 'Create a website (pageview) or application (instance telemetry) target.',
      inputSchema: {
        name: z.string().min(1).max(100),
        kind: z.enum(['pageview', 'instance']).optional(),
        allowed_origins: z.array(z.string()).optional(),
        tracking_mode: z.enum(['standard', 'session', 'minimal']).optional(),
        disclosure_mode: z.enum(['none', 'text', 'banner']).optional(),
        fields: z.array(z.record(z.string(), z.unknown())).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args, extra: any) =>
      run(deps, extra, 'sites_create', args, async (ctx) => {
        requireScope(ctx, 'mcp:write');
        if (allowedSiteIds(ctx)) {
          throw new ToolError('site-restricted API keys cannot create sites');
        }
        const trackingId = randomBytes(8).toString('hex');
        const payload = {
          name: args.name,
          kind: args.kind ?? 'pageview',
          tracking_id: trackingId,
          endpoint_slug: trackingId,
          allowed_origins: args.allowed_origins ?? [],
          tracking_mode: args.tracking_mode ?? 'standard',
          disclosure_mode: args.disclosure_mode ?? 'none',
          fields: args.fields ?? [],
          created_by: ctx.userId,
        };
        const site = await deps.pb.request(ctx.userId, '/api/collections/sites/records', {
          method: 'POST',
          body: JSON.stringify(payload),
          headers: { 'X-Ryni-Tool': 'sites_create' },
        });
        return { site };
      }),
  );

  server.registerTool(
    'sites_update',
    {
      description: 'Update a site name, origins, privacy mode, labels or declared telemetry fields.',
      inputSchema: {
        site_id: z.string(),
        name: z.string().min(1).max(100).optional(),
        allowed_origins: z.array(z.string()).optional(),
        tracking_mode: z.enum(['standard', 'session', 'minimal']).optional(),
        disclosure_mode: z.enum(['none', 'text', 'banner']).optional(),
        labels: z.array(z.string()).optional(),
        fields: z.array(z.record(z.string(), z.unknown())).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args, extra: any) =>
      run(deps, extra, 'sites_update', args, async (ctx) => {
        requireScope(ctx, 'mcp:write');
        const siteId = siteIdFrom(args.site_id);
        requireSiteAccess(ctx, siteId);
        const payload: Record<string, unknown> = {};
        for (const key of ['name', 'allowed_origins', 'tracking_mode', 'disclosure_mode', 'labels', 'fields'] as const) {
          if (args[key] !== undefined) payload[key] = args[key];
        }
        const site = await deps.pb.request(ctx.userId, `/api/collections/sites/records/${siteId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
          headers: { 'X-Ryni-Tool': 'sites_update' },
        });
        return { site };
      }),
  );

  server.registerTool(
    'sites_delete',
    {
      description:
        'Delete a site and all its analytics records. Requires the exact site name in confirm_name.',
      inputSchema: {
        site_id: z.string(),
        confirm_name: z.string().describe('Exact site name, as a safety confirmation'),
        dry_run: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (args: { site_id: string; confirm_name: string; dry_run?: boolean }, extra: any) =>
      run(deps, extra, 'sites_delete', args, async (ctx) => {
        requireScope(ctx, 'mcp:delete');
        const siteId = siteIdFrom(args.site_id);
        requireSiteAccess(ctx, siteId);
        const site = recordFrom<{ id: string; name: string; kind?: string }>(
          await deps.pb.request(ctx.userId, `/api/collections/sites/records/${siteId}`),
        );
        if (site.name !== args.confirm_name) {
          throw new ValidationError('confirm_name does not match the site name');
        }
        if (args.dry_run) {
          return { dry_run: true, would_delete: { id: site.id, name: site.name, kind: site.kind || 'pageview' } };
        }
        await deps.pb.request(ctx.userId, `/api/collections/sites/records/${siteId}`, {
          method: 'DELETE',
          headers: { 'X-Ryni-Tool': 'sites_delete' },
        });
        return { deleted: { id: site.id, name: site.name } };
      }),
  );

  server.registerTool(
    'stats_visitors',
    {
      description: 'Visitor statistics for one site over a date range.',
      inputSchema: {
        site_id: z.string(),
        from: z.string().optional().describe('ISO date, default 7 days ago'),
        to: z.string().optional().describe('ISO date, default now'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { site_id: string; from?: string; to?: string }, extra: any) =>
      run(deps, extra, 'stats_visitors', args, async (ctx) => {
        requireScope(ctx, 'mcp:read');
        const siteId = siteIdFrom(args.site_id);
        requireSiteAccess(ctx, siteId);
        const { from, to } = range(args.from, args.to);
        const stats = await deps.pb.request(
          ctx.userId,
          `/api/ryni/sites/${siteId}/stats?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        );
        return { site_id: siteId, from, to, stats };
      }),
  );

  server.registerTool(
    'stats_live',
    {
      description: 'Current visitors for one site (last 5 minutes).',
      inputSchema: { site_id: z.string() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { site_id: string }, extra: any) =>
      run(deps, extra, 'stats_live', args, async (ctx) => {
        requireScope(ctx, 'mcp:read');
        const siteId = siteIdFrom(args.site_id);
        requireSiteAccess(ctx, siteId);
        const to = new Date();
        const from = new Date(to.getTime() - 5 * 60 * 1000);
        const stats = recordFrom<{ currentVisitors?: number }>(
          await deps.pb.request(
            ctx.userId,
            `/api/ryni/sites/${siteId}/stats?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
          ),
        );
        return { site_id: siteId, currentVisitors: stats.currentVisitors ?? 0, windowMinutes: 5 };
      }),
  );

  server.registerTool(
    'telemetry_stats',
    {
      description: 'Instance telemetry for one application site: running instances, versions and declared fields.',
      inputSchema: {
        site_id: z.string(),
        from: z.string().optional(),
        to: z.string().optional(),
        window_hours: z.number().int().min(1).max(720).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { site_id: string; from?: string; to?: string; window_hours?: number }, extra: any) =>
      run(deps, extra, 'telemetry_stats', args, async (ctx) => {
        requireScope(ctx, 'mcp:read');
        const siteId = siteIdFrom(args.site_id);
        requireSiteAccess(ctx, siteId);
        const { from, to } = range(args.from, args.to);
        const window = args.window_hours ?? 24;
        const stats = await deps.pb.request(
          ctx.userId,
          `/api/ryni/sites/${siteId}/instance-stats?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&window=${window}`,
        );
        return { site_id: siteId, from, to, stats };
      }),
  );

  server.registerTool(
    'telemetry_instances',
    {
      description: 'List running instances for an application site.',
      inputSchema: {
        site_id: z.string(),
        from: z.string().optional(),
        to: z.string().optional(),
        window_hours: z.number().int().min(1).max(720).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { site_id: string; from?: string; to?: string; window_hours?: number }, extra: any) =>
      run(deps, extra, 'telemetry_instances', args, async (ctx) => {
        requireScope(ctx, 'mcp:read');
        const siteId = siteIdFrom(args.site_id);
        requireSiteAccess(ctx, siteId);
        const { from, to } = range(args.from, args.to);
        const window = args.window_hours ?? 24;
        const response = recordFrom<{
          activeInstances?: number;
          totalInstances?: number;
          instances?: Array<Record<string, unknown>>;
        }>(
          await deps.pb.request(
            ctx.userId,
            `/api/ryni/sites/${siteId}/instance-stats?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&window=${window}`,
          ),
        );
        return {
          site_id: siteId,
          activeInstances: response.activeInstances ?? 0,
          totalInstances: response.totalInstances ?? 0,
          instances: response.instances ?? [],
        };
      }),
  );

  server.registerTool(
    'telemetry_instance',
    {
      description: 'Read one instance from an application site telemetry report.',
      inputSchema: {
        site_id: z.string(),
        instance_id: z.string(),
        window_hours: z.number().int().min(1).max(720).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { site_id: string; instance_id: string; window_hours?: number }, extra: any) =>
      run(deps, extra, 'telemetry_instance', args, async (ctx) => {
        requireScope(ctx, 'mcp:read');
        const siteId = siteIdFrom(args.site_id);
        requireSiteAccess(ctx, siteId);
        const window = args.window_hours ?? 24;
        const to = new Date();
        const from = new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
        const response = recordFrom<{ instances?: Array<Record<string, unknown>> }>(
          await deps.pb.request(
            ctx.userId,
            `/api/ryni/sites/${siteId}/instance-stats?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}&window=${window}`,
          ),
        );
        const instance = (response.instances || []).find((item) => String(item.instance_id) === args.instance_id);
        if (!instance) throw new ToolError('instance not found in the selected window');
        return { site_id: siteId, instance };
      }),
  );
}
