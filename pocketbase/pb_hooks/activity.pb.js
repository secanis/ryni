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
