/// <reference path="../../pb_data/types.d.ts" />

// RÝNI — per-site instance telemetry statistics. Registered by
// instance-stats.pb.js.
//
//   GET /api/ryni/sites/{siteId}/instance-stats?from=<ISO>&to=<ISO>&window=<hours>
//
// Reads the `instance_pings` hour buckets and folds them in JS (self-host
// scale, mirrors stats.js). No visitor/session maths: this reports running
// installations, their versions and the values they declared.

var http = require(`${__hooks}/lib/http.js`);
var access = require(`${__hooks}/lib/access.js`);
var getR = http.getR;
var toMs = http.toMs;

var DAY_MS = 24 * 3600 * 1000;

function fail(e, status, message) {
    http.replyError(e, status, message);
}

function str(r, k) {
    return String(getR(r, k) || '');
}

function dayKey(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

function tally(map, value) {
    var key = String(value);
    map[key] = (map[key] || 0) + 1;
}

function topN(map, cap) {
    cap = cap || 10;
    var keys = Object.keys(map);
    keys.sort(function (a, b) {
        return map[b] - map[a];
    });
    var out = [];
    for (var i = 0; i < keys.length && i < cap; i++) {
        out.push({ value: keys[i], count: map[keys[i]] });
    }
    return out;
}

function declaredFields(site) {
    try {
        var raw = site.get('fields');
        if (!raw) return [];
        var text = typeof raw === 'string' ? raw : '';
        if (!text) {
            for (var i = 0; i < raw.length; i++) text += String.fromCharCode(raw[i] & 0xff);
        }
        var parsed = JSON.parse(text || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

function extrasOf(r) {
    var raw = getR(r, 'extras');
    if (!raw) return {};
    try {
        if (typeof raw === 'object' && typeof raw.length !== 'number') return raw;
        var text = typeof raw === 'string' ? raw : '';
        if (!text) {
            for (var i = 0; i < raw.length; i++) text += String.fromCharCode(raw[i] & 0xff);
        }
        return JSON.parse(text || '{}') || {};
    } catch (_) {
        return {};
    }
}

function statsHandler(e) {
    var siteId = String(e.request.pathValue('siteId') || '').trim();
    if (!siteId) return fail(e, 400, 'siteId is required');
    // PocketBase ids are 15 lowercase alphanumerics; validating keeps the
    // inline-quoted filter below safe.
    if (!/^[a-z0-9]{15}$/.test(siteId)) return fail(e, 400, 'invalid siteId');

    var auth = access.authorizeSite($app, e, siteId);
    if (auth.error) return fail(e, auth.error.status, auth.error.message);

    var site = null;
    try {
        site = $app.findRecordById('sites', siteId);
    } catch (_) {
        return fail(e, 404, 'site not found');
    }
    if ((str(site, 'kind') || 'pageview') !== 'instance') {
        return fail(e, 400, 'not an instance site');
    }

    var fromMs = toMs(e.request.url.query().get('from') || '') || Date.now() - 30 * DAY_MS;
    var toMsEnd = toMs(e.request.url.query().get('to') || '') || Date.now();
    var windowHours = Number(e.request.url.query().get('window') || 24);
    if (!isFinite(windowHours) || windowHours <= 0) windowHours = 24;

    var rows = [];
    try {
        rows = $app.findRecordsByFilter('instance_pings', 'site="' + siteId + '"', '-last_seen', 0, 0) || [];
    } catch (_) {
        rows = [];
    }

    // Latest ping per instance inside the requested range.
    var latest = {};
    var firstSeen = {}; // instance id -> earliest bucket `created`
    var inRange = 0;
    var days = {}; // dayKey -> { ids:{}, instanceHours }

    for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var seen = toMs(getR(r, 'last_seen'));
        if (!seen) continue;
        if (seen < fromMs || seen > toMsEnd) continue;
        inRange++;

        var id = str(r, 'instance_id');
        if (!id) continue;

        var createdMs = toMs(getR(r, 'created')) || seen;
        if (!(firstSeen[id] && firstSeen[id] <= createdMs)) firstSeen[id] = createdMs;

        var day = dayKey(seen);
        if (!days[day]) days[day] = { ids: {}, instanceHours: 0 };
        days[day].ids[id] = true;
        days[day].instanceHours++;

        var prev = latest[id];
        if (prev && prev.last_seen >= seen) {
            continue;
        }
        latest[id] = {
            instance_id: id,
            version: str(r, 'version'),
            active_users: Number(getR(r, 'active_users') || 0) || 0,
            deployment: str(r, 'deployment'),
            extras: extrasOf(r),
            last_seen: seen,
        };
    }

    var cutoff = Date.now() - windowHours * 3600 * 1000;
    var instances = [];
    var activeInstances = 0;
    var versions = {};
    var deployments = {};

    for (var key in latest) {
        if (!Object.prototype.hasOwnProperty.call(latest, key)) continue;
        var inst = latest[key];
        instances.push({
            instance_id: inst.instance_id,
            version: inst.version,
            active_users: inst.active_users,
            deployment: inst.deployment,
            extras: inst.extras,
            last_seen: new Date(inst.last_seen).toISOString(),
            first_seen: new Date(firstSeen[inst.instance_id] || inst.last_seen).toISOString(),
        });
        if (inst.last_seen >= cutoff) activeInstances++;
        if (inst.version) tally(versions, inst.version);
        if (inst.deployment) tally(deployments, inst.deployment);
    }

    instances.sort(function (a, b) {
        return b.last_seen.localeCompare(a.last_seen);
    });

    var series = Object.keys(days)
        .sort()
        .map(function (day) {
            return {
                date: day,
                activeInstances: Object.keys(days[day].ids).length,
                instanceHours: days[day].instanceHours,
            };
        });

    // Declared fields: one tally of the latest value per instance, whatever
    // the type — the dashboard renders strings/booleans/numbers the same way.
    var fields = declaredFields(site).map(function (def) {
        var values = {};
        for (var id2 in latest) {
            if (!Object.prototype.hasOwnProperty.call(latest, id2)) continue;
            var v = latest[id2].extras[def.key];
            if (v === undefined || v === null) continue;
            values[String(v)] = (values[String(v)] || 0) + 1;
        }
        var items = topN(values);
        if (def.type === 'number') {
            items = items.map(function (item) {
                return { value: Number(item.value), count: item.count };
            });
        }
        return {
            key: String(def.key || ''),
            label: String(def.label || def.key || ''),
            type: String(def.type || 'string'),
            items: items,
        };
    });

    http.reply(e, 200, {
        activeInstances: activeInstances,
        totalInstances: Object.keys(latest).length,
        windowHours: windowHours,
        instances: instances,
        versions: topN(versions),
        deployments: topN(deployments),
        series: series,
        fields: fields,
    });
}

module.exports = { statsHandler: statsHandler };
