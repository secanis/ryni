/// <reference path="../pb_data/types.d.ts" />

// RÝNI — instance telemetry.
//
// Adds the second site kind and its data collection:
//
//   sites.kind        'pageview' | 'instance' (empty = pageview)
//   sites.fields      declared extra ping fields for instance sites, e.g.
//                     [{ key: 'build', type: 'string', label: 'Build' }]
//   instance_pings    one row per (site, instance_id, hour). The hour bucket
//                     is server-computed UTC and makes retries/restarts
//                     idempotent; `stats` aggregates to days at read time.
//
// No credential: installers are unknown, so the public endpoint slug is the
// only key (see docs/superpowers/specs/2026-11-29-instance-telemetry-design.md).
//
// Idempotent: fields/collections/indexes are only added when missing, the
// backfill only touches empty kinds, and the rate-limit rule is appended only
// when absent.

migrate(
  (app) => {
    function addFields(col, fields) {
      let changed = false;
      for (const f of fields) {
        if (col.fields.getByName(f.name)) continue;
        col.fields.add(f);
        changed = true;
      }
      if (changed) app.save(col);
      return col;
    }

    function addIndex(col, name, fields, unique) {
      const cols = fields
        .split(',')
        .map((f) => '`' + f.trim() + '`')
        .join(', ');
      const sql = `${unique ? 'CREATE UNIQUE INDEX' : 'CREATE INDEX'} IF NOT EXISTS \`${name}\` ON \`${col.name}\` (${cols});`;
      try {
        app.db().newQuery(sql).execute();
      } catch (e) {
        console.log('[migration] index statement skipped:', sql, '—', e && e.message ? e.message : e);
      }
    }

    // -------------------------------------------------------------------
    // 1. sites: kind + declared fields
    // -------------------------------------------------------------------
    const sites = app.findCollectionByNameOrId('sites');
    addFields(sites, [
      new SelectField({
        name: 'kind',
        values: ['pageview', 'instance'],
        maxSelect: 1,
        required: false,
      }),
      new JSONField({ name: 'fields', maxSize: 20000 }),
    ]);

    try {
      app.db().newQuery("UPDATE sites SET kind='pageview' WHERE kind='' OR kind IS NULL").execute();
    } catch (e) {
      console.log('[migration] kind backfill skipped —', e && e.message ? e.message : e);
    }

    // -------------------------------------------------------------------
    // 2. instance_pings (rows only ever written by the ingest hook)
    // -------------------------------------------------------------------
    let pings;
    try {
      pings = app.findCollectionByNameOrId('instance_pings');
    } catch (_) {
      pings = new Collection({ name: 'instance_pings', type: 'base', fields: [] });
      app.save(pings);
      pings = app.findCollectionByNameOrId('instance_pings');
    }

    addFields(pings, [
      // Plain DateField: the hook stamps the first ping of the bucket and
      // tests can backfill deterministic timestamps.
      new DateField({ name: 'created' }),
      new AutodateField({ name: 'updated', onCreate: true, onUpdate: true }),
      new RelationField({ name: 'site', collectionId: sites.id, maxSelect: 1, cascadeDelete: true }),
      new TextField({ name: 'instance_id', required: true, max: 64 }),
      new TextField({ name: 'hour', required: true, max: 20 }),
      new TextField({ name: 'version', max: 50 }),
      new NumberField({ name: 'active_users', onlyInt: true }),
      // Explicit last-ping timestamp (not the autodate `updated`): stats need
      // a controllable timestamp and tests must be able to backfill it.
      new DateField({ name: 'last_seen' }),
      new TextField({ name: 'deployment', max: 30 }),
      new JSONField({ name: 'extras', maxSize: 20000 }),
    ]);
    // All rules stay null (default): $app writes bypass rules, superusers get
    // the API, nobody else does.

    addIndex(pings, 'idx_instance_pings_site_instance_hour', 'site, instance_id, hour', true);
    addIndex(pings, 'idx_instance_pings_site_hour', 'site, hour', false);

    // -------------------------------------------------------------------
    // 3. rate limit for the anonymous ingest route (0003 already shipped)
    // -------------------------------------------------------------------
    try {
      const settings = app.settings();
      const rules = (settings.rateLimits && settings.rateLimits.rules) || [];
      const hasRule = rules.some((r) => r && r.label === 'POST /i/');
      if (!hasRule) {
        settings.rateLimits.rules = rules.concat([
          { label: 'POST /i/', audience: '', duration: 60, maxRequests: 300 },
        ]);
        app.save(settings);
      }
    } catch (e) {
      console.log('[migration] rate-limit rule skipped —', e && e.message ? e.message : e);
    }
  },
  (app) => {
    // Best-effort rollback: keep the data to avoid loss; drop the new kind
    // values only if nothing used them.
    try {
      app.db().newQuery("UPDATE sites SET kind='' WHERE kind='instance'").execute();
    } catch (_e) {}
  },
);
