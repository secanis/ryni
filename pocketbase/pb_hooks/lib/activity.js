/// <reference path="../../pb_data/types.d.ts" />

// RÝNI — activity / audit-log helpers.
//
// Every writer (the request hooks, the authenticated routes, any cron job)
// should go through writeEvent so the shape stays uniform:
//
//   created       stamped explicitly — `audit_events.created` is a plain
//                 DateField, nothing fills it automatically
//   actor_id      from the request auth, NEVER from the request body
//   source        X-Ryni-Source: mcp → 'mcp', otherwise 'dashboard'
//   changes       [{field, before, after}] from diff(), JSON-safe values
//
// Audit writes must never fail the user's action: writeEvent() and prune()
// swallow errors and log instead of throwing.

function getR(record, key) {
    try {
        return record ? record.get(key) : null;
    } catch (_) {
        return null;
    }
}

function text(value, max) {
    if (value == null) return '';
    var s = typeof value === 'string' ? value : JSON.stringify(value);
    return s.length > max ? s.slice(0, max) : s;
}

function actor(e) {
    var id = getR(e.auth, 'id') || '';
    return {
        id: String(id),
        label: text(getR(e.auth, 'email') || getR(e.auth, 'name') || id, 200),
    };
}

// Request headers are only reachable through requestInfo() in record request
// hooks (`e.request` is nil there); the fallback covers custom route hooks.
// RequestInfo lowercases names and turns `-` into `_`.
function header(e, name) {
    try {
        var info = e.requestInfo ? e.requestInfo() : null;
        if (info && info.headers) {
            var v = info.headers[name.toLowerCase().replace(/-/g, '_')];
            if (v != null) return typeof v === 'string' ? v : String(v);
        }
    } catch (_) {
        /* fall through */
    }
    try {
        return e.request && e.request.header ? e.request.header.get(name) || '' : '';
    } catch (_) {
        return '';
    }
}

function source(e) {
    try {
        return header(e, 'X-Ryni-Source') === 'mcp' ? 'mcp' : 'dashboard';
    } catch (_) {
        return 'dashboard';
    }
}

function tool(e) {
    try {
        return header(e, 'X-Ryni-Tool') || '';
    } catch (_) {
        return '';
    }
}

// Truncate a single diff value so an oversized change can never overflow the
// `changes` JSONField (20000 bytes) and silently drop the whole event.
// null/undefined pass through untouched; strings longer than 500 chars are
// sliced to 500; other values are JSON-stringified and, when the result
// exceeds 500 chars, replaced by that string sliced to 500. Small values keep
// their native shape (string/array/object) exactly as before.
function clip(value) {
    if (value == null) return value;
    if (typeof value === 'string') {
        return value.length > 500 ? value.slice(0, 500) : value;
    }
    var s = JSON.stringify(value);
    return s.length > 500 ? s.slice(0, 500) : JSON.parse(s);
}

// Field-level diff for the audit trail. Values are compared through JSON so
// arrays/objects (allowed_origins, labels, fields) compare by value, and the
// stored before/after are detached copies rather than record-backed values.
function diff(original, record, fields) {
    var out = [];
    for (var i = 0; i < fields.length; i++) {
        var f = fields[i];
        var before = getR(original, f);
        var after = getR(record, f);
        var bs = JSON.stringify(before);
        var as = JSON.stringify(after);
        if (bs === as) continue;
        out.push({
            field: f,
            before: clip(before),
            after: clip(after),
        });
    }
    return out;
}

function writeEvent(app, ev) {
    try {
        var col = app.findCollectionByNameOrId('audit_events');
        var rec = new Record(col);
        rec.set('created', ev.created || new Date().toISOString());
        rec.set('actor_id', ev.actor_id || '');
        rec.set('actor_label', text(ev.actor_label, 200));
        rec.set('source', ev.source || 'system');
        rec.set('action', ev.action);
        rec.set('site', ev.site || '');
        rec.set('site_label', text(ev.site_label, 200));
        rec.set('target_id', text(ev.target_id, 100));
        rec.set('target_label', text(ev.target_label, 200));
        rec.set('changes', ev.changes || []);
        rec.set('metadata', ev.metadata || {});
        app.save(rec);
        return rec;
    } catch (e) {
        console.log('[activity] write failed:', e && e.message ? e.message : e);
        return null;
    }
}

// Actions a client may report through `POST /api/ryni/activity`.
//
// Only actions whose source of truth is the caller: API keys and backups.
// Hook-owned actions (`site.*`, `user.*` from the record request hooks in
// activity.pb.js, `settings.updated` from the OIDC route and the settings
// hook) are deliberately NOT allowed — accepting them here would let a client
// forge rows that the server already owns. Any `mcp.<tool>` action is accepted,
// because only the MCP service knows it ran a tool.
// Null-prototype map: a plain object would answer truthy for inherited keys
// such as `toString`/`constructor`, letting those slip past the allow-list.
var ACTIONS = Object.create(null);
ACTIONS['apikey.created'] = true;
ACTIONS['apikey.revoked'] = true;
ACTIONS['backup.created'] = true;

// POST /api/ryni/activity — any authenticated user.
//
// Body: { action, source?, site?, site_label?, target_id?, target_label?,
//         changes?, metadata? }. The actor always comes from the auth record;
// a body `actor_id`/`actor_label` is ignored.
function handler(e) {
    var http = require(`${__hooks}/lib/http.js`);
    var access = require(`${__hooks}/lib/access.js`);
    var body = {};
    try {
        body = JSON.parse(readerToString(e.request.body, 64 * 1024) || '{}') || {};
    } catch (_) {
        body = {};
    }
    var action = String(body.action || '');
    if (!action || (!ACTIONS[action] && action.indexOf('mcp.') !== 0)) {
        return http.replyError(e, 400, 'unknown action');
    }
    var src = body.source === 'mcp' || body.source === 'dashboard' ? body.source : 'dashboard';
    if (body.site) {
        var check = access.authorizeSite(e.app, e, String(body.site));
        if (check.error) return http.replyError(e, check.error.status, check.error.message);
    }
    // MCP read events post `site` for visibility but no `site_label`. Fill the
    // label from the site record so the Activity page can name the site. The
    // access check above already ran; a missing/invalid site must never break
    // the route, so the lookup is best-effort.
    var siteLabel = text(body.site_label, 200);
    if (body.site && !siteLabel) {
        try {
            siteLabel = text(getR(e.app.findRecordById('sites', String(body.site)), 'name'), 200);
        } catch (_) {
            /* leave empty */
        }
    }
    var a = actor(e);
    var rec = writeEvent(e.app, {
        actor_id: a.id,
        actor_label: a.label,
        source: src,
        action: action,
        site: body.site ? String(body.site) : '',
        site_label: siteLabel,
        target_id: text(body.target_id, 100),
        target_label: text(body.target_label, 200),
        changes: Array.isArray(body.changes) ? body.changes.slice(0, 50) : [],
        metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {},
    });
    if (!rec) return http.replyError(e, 500, 'failed to record activity');
    http.reply(e, 201, { id: rec.id });
}

// POST /api/ryni/activity/prune — superusers only (enforced by the route's
// middleware). Returns the number of rows removed.
function pruneHandler(e) {
    var http = require(`${__hooks}/lib/http.js`);
    http.reply(e, 200, { deleted: prune(e.app) });
}

function retentionCutoff(nowMs, days) {
    return new Date(nowMs - days * 24 * 60 * 60 * 1000).toISOString();
}

// Deletes audit rows older than the retention window (default 90 days) in
// batches. Meant to be called from a cron/backup hook, never a request path.
function prune(app) {
    var days = parseInt($os.getenv('RYNI_ACTIVITY_RETENTION_DAYS') || '90', 10);
    if (!isFinite(days) || days < 1) days = 90;
    var cutoff = retentionCutoff(Date.now(), days);
    var deleted = 0;
    try {
        for (;;) {
            var rows =
                app.findRecordsByFilter('audit_events', 'created < {:cutoff}', '', 500, 0, {
                    cutoff: cutoff,
                }) || [];
            if (!rows.length) break;
            for (var i = 0; i < rows.length; i++) {
                app.delete(rows[i]);
                deleted++;
            }
            if (rows.length < 500) break;
        }
    } catch (e) {
        console.log('[activity] prune failed:', e && e.message);
    }
    return deleted;
}

module.exports = {
    actor: actor,
    source: source,
    tool: tool,
    diff: diff,
    writeEvent: writeEvent,
    retentionCutoff: retentionCutoff,
    prune: prune,
    handler: handler,
    pruneHandler: pruneHandler,
};
