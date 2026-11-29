/// <reference path="../pb_data/types.d.ts" />

// RÝNI — validate `sites.fields` (declared instance-telemetry fields).
//
// The frontend normalises the textarea, but the collection API is the real
// boundary: a direct API caller must not declare a key that shadows a
// built-in ping column (version, activeUsers, …) or more than 20 fields.
// The rules live in lib/site-fields.js (required inside the hook).

onRecordCreateRequest((e) => {
    require(`${__hooks}/lib/site-fields.js`).validate(e.record);
    e.next();
}, 'sites');

onRecordUpdateRequest((e) => {
    require(`${__hooks}/lib/site-fields.js`).validate(e.record);
    e.next();
}, 'sites');
