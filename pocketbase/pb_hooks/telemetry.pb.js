/// <reference path="../pb_data/types.d.ts" />

// RÝNI — anonymous instance telemetry.
//
// Two cron jobs (JSVM has no setTimeout/setInterval):
//   - daily: forced ping once a day at 04:17 server local time (UTC in the
//            container images; force bypasses the recent guard).
//   - boot:  every minute, guarded by a 20 h min-interval so a freshly deployed
//            instance pings once shortly after boot and then stays quiet.
// Plus a manual, superuser-only route for operators to rotate the instance id.

console.log("[ryni-telemetry] loading");

cronAdd("ryni_telemetry_daily", "17 4 * * *", () => {
    require(`${__hooks}/lib/telemetry.js`).runPing($app, { force: true });
});

cronAdd("ryni_telemetry_boot", "* * * * *", () => {
    require(`${__hooks}/lib/telemetry.js`).runPing($app, { minIntervalMs: 20 * 60 * 60 * 1000 });
});

routerAdd("POST", "/api/ryni/telemetry/ping", (e) => {
    require(`${__hooks}/lib/telemetry.js`).pingHandler(e);
}, $apis.requireSuperuserAuth());

console.log("[ryni-telemetry] registered POST /api/ryni/telemetry/ping");
