/// <reference path="../pb_data/types.d.ts" />

// RÝNI — audit trail for the built-in `sites` collection API.
//
// Both the dashboard and the MCP server go through the collection endpoints,
// so the request hooks are the single capture point. The MCP sends
// `X-Ryni-Source: mcp` + `X-Ryni-Tool: <tool>`; everything else is
// `dashboard`. Actor always comes from the request auth.
//
// Writes run AFTER e.next() (the record must exist / be gone first) and
// lib/activity.js swallows failures, so auditing can never break the action.
// A no-op update produces no event.

const sites = 'sites';

onRecordCreateRequest((e) => {
    e.next();
    const lib = require(`${__hooks}/lib/activity.js`);
    const a = lib.actor(e);
    const tool = lib.tool(e);
    lib.writeEvent(e.app, {
        actor_id: a.id,
        actor_label: a.label,
        source: lib.source(e),
        action: 'site.created',
        site: e.record.id,
        site_label: e.record.get('name'),
        target_id: e.record.id,
        target_label: e.record.get('name'),
        changes: [],
        metadata: tool ? { tool: tool } : {},
    });
}, sites);

onRecordUpdateRequest((e) => {
    // Fields worth diffing. `created_by`/`created` are immutable, and no
    // secret ever lives on a site record. Declared inside the handler: the
    // hook executor VM does not see the file's top-level bindings.
    const diffFields = [
        'name',
        'allowed_origins',
        'tracking_mode',
        'disclosure_mode',
        'labels',
        'fields',
        'kind', // not on `sites` yet; diff() ignores absent fields
        'endpoint_slug',
        'tracking_id',
        'managers',
        'viewers',
    ];
    const lib = require(`${__hooks}/lib/activity.js`);
    const before = e.record.original();
    e.next();
    const changes = lib.diff(before, e.record, diffFields);
    if (!changes.length) return;
    const a = lib.actor(e);
    const tool = lib.tool(e);
    lib.writeEvent(e.app, {
        actor_id: a.id,
        actor_label: a.label,
        source: lib.source(e),
        action: 'site.updated',
        site: e.record.id,
        site_label: e.record.get('name'),
        target_id: e.record.id,
        target_label: e.record.get('name'),
        changes: changes,
        metadata: tool ? { tool: tool } : {},
    });
}, sites);

onRecordDeleteRequest((e) => {
    const lib = require(`${__hooks}/lib/activity.js`);
    const a = lib.actor(e);
    // Snapshot before the row is gone; the site relation is left empty so the
    // event survives the deletion (site_label keeps the name).
    const snap = { id: e.record.id, name: e.record.get('name') };
    e.next();
    lib.writeEvent(e.app, {
        actor_id: a.id,
        actor_label: a.label,
        source: lib.source(e),
        action: 'site.deleted',
        site: '',
        site_label: snap.name,
        target_id: snap.id,
        target_label: snap.name,
        changes: [],
        metadata: {},
    });
}, sites);

// RÝNI — audit trail for the built-in `users` collection.
//
// Users are global (no site), so `site` stays empty and the email doubles as
// the human-readable label. The password is never diffed or stored: the diff
// fields are limited to email/name/verified, and a submitted password is only
// detected by presence in the request body.

onRecordCreateRequest((e) => {
    const lib = require(`${__hooks}/lib/activity.js`);
    const a = lib.actor(e);
    const tool = lib.tool(e);
    e.next();
    lib.writeEvent(e.app, {
        actor_id: a.id,
        actor_label: a.label,
        source: lib.source(e),
        action: 'user.created',
        site: '',
        site_label: '',
        target_id: e.record.id,
        target_label: e.record.get('email'),
        changes: [],
        metadata: tool ? { tool: tool } : {},
    });
}, 'users');

onRecordUpdateRequest((e) => {
    // No secrets on the record itself, but a submitted password must never
    // enter `changes` — only its presence is looked at.
    const diffFields = ['email', 'name', 'verified'];
    const lib = require(`${__hooks}/lib/activity.js`);
    const before = e.record.original();
    let passwordChanged = false;
    try {
        const body = e.requestInfo().body || {};
        passwordChanged = !!body.password;
    } catch (_) {
        /* no request body — nothing submitted */
    }
    e.next();
    const changes = lib.diff(before, e.record, diffFields);
    let action = '';
    if (changes.length) action = 'user.updated';
    else if (passwordChanged) action = 'user.password_changed';
    else return;
    const a = lib.actor(e);
    const tool = lib.tool(e);
    lib.writeEvent(e.app, {
        actor_id: a.id,
        actor_label: a.label,
        source: lib.source(e),
        action: action,
        site: '',
        site_label: '',
        target_id: e.record.id,
        target_label: e.record.get('email'),
        changes: changes,
        metadata: tool ? { tool: tool } : {},
    });
}, 'users');

onRecordDeleteRequest((e) => {
    const lib = require(`${__hooks}/lib/activity.js`);
    const a = lib.actor(e);
    const tool = lib.tool(e);
    // Snapshot before the row is gone.
    const snap = { id: e.record.id, email: e.record.get('email') };
    e.next();
    lib.writeEvent(e.app, {
        actor_id: a.id,
        actor_label: a.label,
        source: lib.source(e),
        action: 'user.deleted',
        site: '',
        site_label: '',
        target_id: snap.id,
        target_label: snap.email,
        changes: [],
        metadata: tool ? { tool: tool } : {},
    });
}, 'users');

routerAdd(
    'POST',
    '/api/ryni/activity',
    (e) => {
        require(`${__hooks}/lib/activity.js`).handler(e);
    },
    $apis.requireAuth(),
);

routerAdd(
    'POST',
    '/api/ryni/activity/prune',
    (e) => {
        require(`${__hooks}/lib/activity.js`).pruneHandler(e);
    },
    $apis.requireSuperuserAuth(),
);

// RÝNI — daily retention prune.
//
// Runs at 03:00 server time and drops audit rows older than
// RYNI_ACTIVITY_RETENTION_DAYS (default 90). `require` is called inside the
// callback because the hook executor VM does not see the file's top-level
// bindings. prune() swallows errors, so a failed prune can never take the app
// down; only a malformed cron expression would, and this one is fixed.
cronAdd('activity-retention', '0 3 * * *', () => {
    require(`${__hooks}/lib/activity.js`).prune($app);
});

// RÝNI — best-effort audit of PocketBase settings changes.
//
// The dashboard never edits PB settings (OIDC lives on the `users`
// collection), so this only covers the raw API / admin UI. It records a single
// marker and no values — settings contain secrets (SMTP password, S3 keys).
// Everything is wrapped in try/catch so a settings save can never fail from
// auditing, and the event is only written when something actually changed.
onSettingsUpdateRequest((e) => {
    // e.next() runs the real save; it stays outside the try so a genuine
    // settings error is never swallowed by the audit wrapper.
    e.next();
    try {
        const lib = require(`${__hooks}/lib/activity.js`);
        if (JSON.stringify(e.oldSettings) === JSON.stringify(e.newSettings)) return;
        const auth = e.auth;
        lib.writeEvent(e.app, {
            actor_id: auth ? String(auth.id || '') : '',
            actor_label: auth ? String(auth.get('email') || auth.id || '') : '',
            source: 'dashboard',
            action: 'settings.updated',
            site: '',
            target_id: 'pocketbase',
            target_label: 'PocketBase settings',
            changes: [{ field: 'settings', before: 'changed', after: 'changed' }],
            metadata: { kind: 'settings' },
        });
    } catch (err) {
        console.log('[activity] settings event skipped:', err && err.message ? err.message : err);
    }
});
