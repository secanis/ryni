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
            before: JSON.parse(bs === undefined ? 'null' : bs),
            after: JSON.parse(as === undefined ? 'null' : as),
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
};
