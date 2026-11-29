---
title: Instance telemetry
description: Let a self-hosted application report that it is running, its version and its user count.
---

Rýni tracks two kinds of targets. A **site** measures page views. An
**instance** target measures running applications: how many installations are
alive, which versions they run, and whatever numbers they choose to report.

Create one under **Instance telemetry → Add application**. You get a ping URL
and a dashboard, nothing to embed.

## The ping

The application sends one small JSON `POST` per hour (once a day is fine too):

```bash
curl -X POST https://ryni.example/i/<endpoint_slug> \
  -H 'Content-Type: application/json' \
  -d '{
    "instance_id": "6f1c1a3e-7d9b-4c2b-9c1e-0b2a4f5d6e70",
    "version": "1.4.2",
    "activeUsers": 12,
    "deployment": "docker"
  }'
```

- **`instance_id`** (required) — a random value the application generates once
  at install and keeps. 8–64 characters. It is not a person; it identifies one
  installation.
- **`version`**, **`deployment`** — free text, shown as breakdowns.
- **`activeUsers`** — integer, shown per instance.
- **extra fields** — anything you declare on the target (see below).

A successful ping answers `204`. There is **no credential**: the URL is the
key, because anyone can self-host the application and a secret would end up in
every install guide. Treat the slug like a public identifier.

## One row per hour

Pings are bucketed by the server into the current UTC hour. Sending twice in
the same hour updates the same row instead of creating a new one, so retries,
restarts and crash loops are harmless. Sent later, it lands in a later bucket.

## Declaring extra fields

Open the target's settings and list fields as `key:type:label`:

```
build:string:Build
storageGb:number:Storage (GB)
haEnabled:boolean:HA enabled
```

Up to 20 fields, types `string`, `number` or `boolean`. Only declared keys are
stored; a wrong-typed value or an undeclared key is dropped without failing the
ping. `version`, `activeUsers` and `deployment` are always accepted and cannot
be re-declared.

This is a data-shape contract, not authentication — it keeps the dashboard
readable, it does not stop someone who knows the URL from posting invented
instances.

## Reading the dashboard

- **Running (24 h)** — instances that pinged within the active window.
- **Total instances** — instances seen in the selected date range.
- **Versions / deployments** — latest value per instance.
- **Declared field panels** — how many instances report each value.
- **Instances table** — per installation: version, users, deployment, last seen.

No page-view metrics (views, sessions, bounce rate) are computed for instance
targets, and no visitor identifiers, cookies or browser data are collected.

## Opting out

The application decides whether to ping. If it stops, the instance simply goes
quiet and drops out of the running count — no data is deleted.
