# RÝNI Helm Chart

Privacy-preserving, self-hosted web analytics — PocketBase backend + SolidJS
frontend served by nginx.

- **No cookies**, honors Do Not Track, no raw IP logging.
- Two tracking variants: direct (CORS-gated) and same-origin proxy.

> The web docs mirror this file at <https://ryni.secanis.ch/docs/helm/>. Keep the two in sync.

## Install

```bash
# From the Helm repo (index.yaml published to gh-pages on release):
helm repo add ryni https://ryni.secanis.ch/
helm repo update
helm install ryni ryni/ryni \
  --set ingress.hosts[0].host=analytics.example.com \
  --set pocketbase.persistence.storageClass=longhorn
```

Or from a local checkout:

```bash
helm install ryni ./helm/ryni \
  --set ingress.hosts[0].host=analytics.example.com \
  --set pocketbase.persistence.storageClass=longhorn
```

## First login

On first boot the chart auto-creates a superuser from the generated Secret
(`<release>-pocketbase-superuser`). Fetch the credentials:

```bash
kubectl get secret -n ryni ryni-pocketbase-superuser \
  -o jsonpath='{.data.PB_SUPERUSER_EMAIL}' | base64 -d; echo
kubectl get secret -n ryni ryni-pocketbase-superuser \
  -o jsonpath='{.data.PB_SUPERUSER_PASSWORD}' | base64 -d; echo
```

Then sign in at `https://<host>/login`. The `/setup` page is a fallback for
when `PB_SUPERUSER_*` was not supplied; with the headless upsert it is not
needed.

## Important notes

- **Namespace creation**: pick ONE of `namespace.create: true` (default) or
  `helm install --create-namespace`. Using both can race.
- **Data safety**: the PVC, `PB_SECRET` Secret, superuser Secret and Namespace
  are all annotated `helm.sh/resource-policy: keep` so `helm uninstall` does
  not destroy them. When MCP is enabled, its state PVC and Secret are kept too.
  Re-installs re-read the same `PB_SECRET` and decrypt the existing `data.db`.
- **StorageClass reclaim policy**: `resource-policy: keep` protects the PVC
  from Helm. Protecting the underlying *PV* (survive PVC deletion) requires
  the StorageClass's `reclaimPolicy: Retain` — set that cluster-side.
- **`PB_SECRET` must never rotate**: it is the AES key for the encrypted
  `data.db`. The chart pins it via `lookup` on upgrade.

## MCP (optional)

Set `mcp.enabled=true` to deploy the MCP sidecar in the same release:

```bash
helm upgrade --install ryni ryni/ryni \
  --set ingress.hosts[0].host=analytics.example.com \
  --set mcp.enabled=true
```

This creates the MCP Deployment, Service, PVC and Secret, proxies `/mcp`,
`/oauth/*` and the OAuth well-known paths through the frontend nginx, and
advertises `https://<ingress host>/mcp` in the app. Superuser **Settings →
MCP integration** shows that endpoint; with the flag off it says MCP is not
available.

Override `mcp.url` if the endpoint is served from a different origin (for
example, `mcp.url=https://mcp.example.com/mcp`). The sidecar stores OAuth
grants and API keys in its own 1Gi PVC; keep `mcp.secret` (auto-generated) so
stored PocketBase tokens stay decryptable. The MCP image tag should match the
RÝNI release (`mcp.image.tag`); the chart expects a published
`docker.io/secanis/ryni-mcp` image
(<https://hub.docker.com/r/secanis/ryni-mcp>, currently awaiting its first
push). See <https://ryni.secanis.ch/docs/mcp/> for the endpoint,
authentication, tools, and image contract.

## Parameters

See `values.yaml` for the full, commented list. The commonly-overridden ones:

| Key | Default | Description |
| --- | --- | --- |
| `ingress.enabled` | `true` | Create an Ingress |
| `ingress.hosts[0].host` | `ryni.example.com` | Public hostname |
| `mcp.enabled` | `false` | Deploy and advertise the MCP sidecar |
| `mcp.url` | `""` | Override the public MCP endpoint (default derived from ingress) |
| `mcp.image.tag` | `v0.1.0` | MCP sidecar image tag |
| `mcp.keyPrefix` | `ryni` | Personal API-key prefix |
| `mcp.persistence.size` | `1Gi` | MCP state PVC size |
| `pocketbase.persistence.storageClass` | `longhorn` | StorageClass for `pb_data` |
| `pocketbase.persistence.size` | `5Gi` | PVC size |
| `pocketbase.superuser.existingSecret` | `""` | Bring your own superuser Secret |
| `pocketbase.secret.existingSecret` | `""` | Bring your own `PB_SECRET` Secret |
| `pocketbase.telemetry.enabled` | `true` | Send anonymous instance telemetry to RÝNI. `false` sets `RYNI_TELEMETRY=0`. |
| `pocketbase.deployment` | `helm` | Deployment kind reported in the telemetry ping. |
| `frontend.replicaCount` | `2` | Frontend replicas |

## Values schema

`helm/ryni/values.schema.json` describes every value in `values.yaml` — type,
default, description, and the allowed values for closed sets such as
`pocketbase.service.type` and `ingress.hosts[].paths[].pathType`. Artifact Hub
renders it as the chart's value table, so the parameters are documented on the
package page instead of only in the repo.

Helm validates values against the schema on install and upgrade, which means a
typo'd enum fails immediately with a clear message. The schema is intentionally
permissive: unknown keys are still ignored and no value is required, so
existing values files keep working.

`make lint-helm` fails when a key in `values.yaml` has no matching schema path,
or when a schema `default` disagrees with `values.yaml`.

## Testing

```bash
make lint-helm    # helm lint + values-schema sync + helm template render check
make test-helm    # full kind-based end-to-end test (builds images, installs, smokes)
```
