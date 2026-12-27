/// <reference path="../pb_data/types.d.ts" />

// RÝNI — superuser-only instance settings for anonymous telemetry.
//
//   telemetry_disabled    (bool)  operator opt-out; absent/false = enabled
//   telemetry_instance_id (text)  random 32-hex id, created on first ping
//   telemetry_last_ping   (date)  last successful ping timestamp
//
// Purely additive and idempotent. Rules stay null (superuser-only): the
// backend writes via $app, and superusers bypass collection rules.

migrate(
  (app) => {
    let col;
    try {
      col = app.findCollectionByNameOrId('instance_settings');
    } catch (_) {
      col = new Collection({ name: 'instance_settings', type: 'base', fields: [] });
      app.save(col);
      col = app.findCollectionByNameOrId('instance_settings');
    }

    const add = (f) => {
      if (!col.fields.getByName(f.name)) col.fields.add(f);
    };

    add(new AutodateField({ name: 'created', onCreate: true, onUpdate: false }));
    add(new AutodateField({ name: 'updated', onCreate: true, onUpdate: true }));
    add(new BoolField({ name: 'telemetry_disabled' }));
    add(new TextField({ name: 'telemetry_instance_id', max: 64 }));
    add(new DateField({ name: 'telemetry_last_ping' }));
    app.save(col);
  },
  (app) => {
    // Keep the collection/data: rollback must not drop telemetry state.
  },
);
