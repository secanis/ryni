/// <reference path="../pb_data/types.d.ts" />

// RÝNI — activity / audit log.
//
// Creates the append-only `audit_events` collection written by the request
// hooks (sites/users), the authenticated activity route and the MCP service:
//
//   created       sort key, stamped by the writer (plain DateField so tests
//                 can backfill deterministic timestamps)
//   actor_id      user OR superuser id — a plain string, not a relation,
//                 because the actor may live in `_superusers`
//   actor_label   email/name snapshot at write time
//   source        dashboard | mcp | system
//   action        e.g. site.updated, mcp.stats_visitors
//   site          relation → sites, drives visibility
//   site_label    name snapshot, survives site deletion
//   target_*      the changed site/user/key
//   changes       [{field, before, after}], redacted
//   metadata      e.g. {tool, duration_ms}, never secrets
//
// Immutable through the API: create/update/delete rules stay null (only
// superusers, plus $app writes from hooks/routes, can write). Visibility:
// your own actions, plus any event on a site you created/manage/view.
//
// Idempotent: fields/indexes are only added when missing.

migrate(
  (app) => {
    let col;
    try {
      col = app.findCollectionByNameOrId('audit_events');
    } catch (_) {
      col = new Collection({ name: 'audit_events', type: 'base', fields: [] });
      app.save(col);
      col = app.findCollectionByNameOrId('audit_events');
    }

    const add = (f) => {
      if (!col.fields.getByName(f.name)) col.fields.add(f);
    };

    add(new DateField({ name: 'created' }));
    add(new TextField({ name: 'actor_id', required: true, max: 100 }));
    add(new TextField({ name: 'actor_label', max: 200 }));
    add(new SelectField({ name: 'source', values: ['dashboard', 'mcp', 'system'], maxSelect: 1 }));
    add(new TextField({ name: 'action', required: true, max: 100 }));
    add(
      new RelationField({
        name: 'site',
        collectionId: app.findCollectionByNameOrId('sites').id,
        maxSelect: 1,
        cascadeDelete: false,
      }),
    );
    add(new TextField({ name: 'site_label', max: 200 }));
    add(new TextField({ name: 'target_id', max: 100 }));
    add(new TextField({ name: 'target_label', max: 200 }));
    add(new JSONField({ name: 'changes', maxSize: 20000 }));
    add(new JSONField({ name: 'metadata', maxSize: 5000 }));
    app.save(col);

    // Rules are set after the fields exist: PB validates rule expressions
    // against the collection schema at save time.
    const rule =
      "@request.auth.id != '' && (actor_id = @request.auth.id || (site != \"\" && (site.created_by = @request.auth.id || site.managers ~ @request.auth.id || site.viewers ~ @request.auth.id)))";
    col.listRule = rule;
    col.viewRule = rule;
    col.createRule = null;
    col.updateRule = null;
    col.deleteRule = null;
    app.save(col);

    const idx = (name, cols) => {
      const sql = `CREATE INDEX IF NOT EXISTS \`${name}\` ON \`audit_events\` (${cols});`;
      try {
        app.db().newQuery(sql).execute();
      } catch (e) {
        console.log('[migration] index skipped:', e && e.message);
      }
    };
    idx('idx_audit_created', '`created`');
    idx('idx_audit_site_created', '`site`,`created`');
    idx('idx_audit_actor_created', '`actor_id`,`created`');
  },
  (app) => {
    // Keep the data: dropping the collection would lose the audit trail.
  },
);
