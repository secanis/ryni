/// <reference path="../pb_data/types.d.ts" />

// RÝNI — per-site instance telemetry statistics route.
//
//   GET /api/ryni/sites/{siteId}/instance-stats?from=<ISO>&to=<ISO>&window=<hours>
//
// Auth: $apis.requireAuth() (any valid JWT); the handler then checks the caller
// is a superuser or a member (viewer/manager) of the site.

console.log('[ryni-instance-stats] loading');

routerAdd(
    'GET',
    '/api/ryni/sites/{siteId}/instance-stats',
    (e) => {
        require(`${__hooks}/lib/instance-stats.js`).statsHandler(e);
    },
    $apis.requireAuth(),
);

console.log('[ryni-instance-stats] registered GET /api/ryni/sites/{siteId}/instance-stats');
