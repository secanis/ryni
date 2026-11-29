/// <reference path="../../pb_data/types.d.ts" />

// RÝNI — `sites.fields` validation. require()d INSIDE the request hook:
// PocketBase runs hooks in an executor VM that does not see this file's
// top-level variables.

var BUILT_IN_KEYS = ['instance_id', 'version', 'activeUsers', 'deployment'];
var FIELD_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
var FIELD_TYPES = ['string', 'number', 'boolean'];
var MAX_FIELDS = 20;

// `fields` surfaces as a JS array, a JSON string or a Go []byte depending on
// where the hook runs; normalise all three.
function fieldsOf(record) {
    var raw = null;
    try {
        raw = record.get('fields');
    } catch (_) {
        return [];
    }
    if (raw == null || raw === '') return [];
    if (typeof raw === 'string') {
        try {
            return JSON.parse(raw) || [];
        } catch (_) {
            return [];
        }
    }
    if (typeof raw.length === 'number') {
        // Go byte array (numbers) vs JS array (objects).
        if (raw.length > 0 && typeof raw[0] === 'number') {
            var text = '';
            for (var i = 0; i < raw.length; i++) text += String.fromCharCode(raw[i] & 0xff);
            try {
                return JSON.parse(text || '[]') || [];
            } catch (_) {
                return [];
            }
        }
        return raw;
    }
    return [];
}

function validate(record) {
    var fields = fieldsOf(record);
    if (!Array.isArray(fields)) throw new BadRequestError('fields must be an array');
    if (fields.length > MAX_FIELDS) {
        throw new BadRequestError('at most ' + MAX_FIELDS + ' fields are allowed');
    }

    for (var i = 0; i < fields.length; i++) {
        var f = fields[i] || {};
        var key = String(f.key || '');
        if (!FIELD_KEY.test(key)) throw new BadRequestError('invalid field key: ' + key);
        if (BUILT_IN_KEYS.indexOf(key) !== -1) {
            throw new BadRequestError('field key is reserved: ' + key);
        }
        if (FIELD_TYPES.indexOf(String(f.type || '')) === -1) {
            throw new BadRequestError('invalid field type for ' + key);
        }
        if (f.label != null && String(f.label).length > 100) {
            throw new BadRequestError('field label too long for ' + key);
        }
    }
}

module.exports = { validate: validate };
