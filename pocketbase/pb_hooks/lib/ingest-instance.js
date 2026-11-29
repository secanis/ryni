/// <reference path="../../pb_data/types.d.ts" />

// RÝNI — instance telemetry ingest.
//
// Loaded via require() inside the route handler (loader/executor VM split).
// Route: POST /i/{slug}
//
// Design notes:
//   - No credential. Installers are unknown strangers, so the public slug is
//     the only key; a shared secret would end up in every install guide. The
//     hourly bucket keeps repeats idempotent and the IP rate limit caps volume.
//   - Shape, not trust: only declared extra fields are stored, and only when
//     the value matches the declared type. Undeclared keys are dropped
//     silently — a ping must not fail because the app grew a debug field.
//   - One row per (site, instance_id, hour). `hour` is server-computed UTC, so
//     a replayed ping always lands in the current bucket.

var INSTANCE_ID = /^[A-Za-z0-9_.:-]{8,64}$/;
var MAX_BODY = 4 * 1024;
var MAX_ACTIVE_USERS = 10000000;

function noContent(e) {
    e.response.header().set('Cache-Control', 'no-store');
    e.noContent(204);
}

function str(v, max) {
    return String(v == null ? '' : v).slice(0, max);
}

function readJsonBody(e) {
    try {
        return JSON.parse(readerToString(e.request.body, MAX_BODY) || '{}') || {};
    } catch (_) {
        return {};
    }
}

// JSONField values surface as a Go []byte (array of ints) in the JSVM.
function bytesToUtf8(b) {
    if (!b) return '';
    if (typeof b === 'string') return b;
    var out = '';
    for (var i = 0; i < b.length; i++) {
        out += String.fromCharCode(b[i] & 0xFF);
    }
    return out;
}

function declaredFields(site) {
    try {
        var raw = JSON.parse(bytesToUtf8(site.get('fields')) || '[]');
        return Array.isArray(raw) ? raw : [];
    } catch (_) {
        return [];
    }
}

// Keep only declared keys whose value matches the declared type.
function extrasFrom(body, declared) {
    var out = {};
    for (var i = 0; i < declared.length; i++) {
        var def = declared[i] || {};
        var key = str(def.key, 32);
        if (!key || !Object.prototype.hasOwnProperty.call(body, key)) continue;
        var value = body[key];
        if (def.type === 'string') {
            if (typeof value !== 'string') continue;
            out[key] = value.slice(0, 200);
        } else if (def.type === 'number') {
            if (typeof value !== 'number' || !isFinite(value)) continue;
            out[key] = value;
        } else if (def.type === 'boolean') {
            if (typeof value !== 'boolean') continue;
            out[key] = value;
        }
    }
    return out;
}

function activeUsers(v) {
    var n = Number(v);
    if (!isFinite(n)) return null;
    // Clamp (not drop): a negative value must become 0, otherwise an update
    // would silently keep the previous count.
    return Math.max(0, Math.min(Math.floor(n), MAX_ACTIVE_USERS));
}

function applyPayload(rec, payload) {
    rec.set('last_seen', payload.now);
    if (payload.version !== undefined) rec.set('version', payload.version);
    if (payload.deployment !== undefined) rec.set('deployment', payload.deployment);
    if (payload.active_users !== null) rec.set('active_users', payload.active_users);
    rec.set('extras', payload.extras);
}

// findFirstRecordByFilter THROWS "sql: no rows in result set" on a miss in
// this PocketBase version — wrap it so a miss is just null.
function findPing(siteId, instanceId, hour) {
    // Values are already constrained (ids from records, instance_id regex,
    // server-generated hour), so inline quoting is safe and avoids the
    // param-binding quirks seen with this PB build's filter helper.
    var filter =
        'site="' + siteId + '" && instance_id="' + instanceId + '" && hour="' + hour + '"';
    try {
        return $app.findFirstRecordByFilter('instance_pings', filter);
    } catch (_) {
        return null;
    }
}

function upsert(siteId, payload) {
    var found = findPing(siteId, payload.instance_id, payload.hour);
    if (found) {
        applyPayload(found, payload);
        $app.save(found);
        return;
    }

    var rec = new Record($app.findCollectionByNameOrId('instance_pings'));
    rec.set('created', new Date().toISOString());
    rec.set('site', siteId);
    rec.set('instance_id', payload.instance_id);
    rec.set('hour', payload.hour);
    applyPayload(rec, payload);

    try {
        $app.save(rec);
    } catch (err) {
        // Concurrent first ping of the same instance-hour won the insert.
        var loser = findPing(siteId, payload.instance_id, payload.hour);
        if (!loser) throw err;
        applyPayload(loser, payload);
        $app.save(loser);
    }
}

function handler(e) {
    var slug = str(e.request.pathValue('slug'), 100);

    var site = null;
    try {
        site = $app.findFirstRecordByFilter('sites', 'endpoint_slug={:s} || tracking_id={:s}', { s: slug });
    } catch (_) {}

    if (!site || (str(site.get('kind'), 20) || 'pageview') !== 'instance') {
        e.response.header().set('Cache-Control', 'no-store');
        e.string(404, '{}');
        return;
    }

    var body = readJsonBody(e);
    var instanceId = str(body.instance_id, 64);
    if (!INSTANCE_ID.test(instanceId)) {
        e.string(400, JSON.stringify({ ok: false, error: 'invalid instance_id' }));
        return;
    }

    upsert(site.id, {
        instance_id: instanceId,
        hour: new Date().toISOString().slice(0, 13),
        version: body.version === undefined ? undefined : str(body.version, 50),
        deployment: body.deployment === undefined ? undefined : str(body.deployment, 30),
        active_users: activeUsers(body.activeUsers),
        now: new Date().toISOString(),
        extras: extrasFrom(body, declaredFields(site)),
    });

    noContent(e);
}

module.exports = { handler: handler };
