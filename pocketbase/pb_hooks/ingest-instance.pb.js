/// <reference path="../pb_data/types.d.ts" />

// RÝNI — instance telemetry ingest route.
//
//   POST /i/{slug}
//
// No auth middleware: the public site slug is the only key (design decision —
// installers are unknown, so a shared secret would be published anyway). The
// handler lives in pb_hooks/lib/ingest-instance.js and is require()d inside
// the handler (loader/executor VM split).

console.log('[ryni-instance-ingest] loading');

routerAdd('POST', '/i/{slug}', (e) => {
    require(`${__hooks}/lib/ingest-instance.js`).handler(e);
});

console.log('[ryni-instance-ingest] registered POST /i/{slug}');
