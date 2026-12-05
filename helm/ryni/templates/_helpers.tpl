{{/*
Expand the name of the chart.
*/}}
{{- define "ryni.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Create a default fully qualified app name.
We truncate at 63 chars because some K8s name fields are limited to this (RFC 1123).
*/}}
{{- define "ryni.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Create the name of the ServiceAccount to use.
*/}}
{{- define "ryni.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "ryni.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{/*
Common labels (applied to every resource).
*/}}
{{- define "ryni.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "ryni.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/*
Selector labels (used in matchLabels; must be stable across upgrades).
*/}}
{{- define "ryni.selectorLabels" -}}
app.kubernetes.io/name: {{ include "ryni.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
Component-specific selector labels.
*/}}
{{- define "ryni.pocketbase.selectorLabels" -}}
{{ include "ryni.selectorLabels" . }}
app.kubernetes.io/component: pocketbase
{{- end -}}

{{- define "ryni.frontend.selectorLabels" -}}
{{ include "ryni.selectorLabels" . }}
app.kubernetes.io/component: frontend
{{- end -}}

{{/*
PocketBase fullname helpers (for resources that need a stable name).
*/}}
{{- define "ryni.pocketbase.fullname" -}}
{{- printf "%s-pocketbase" (include "ryni.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "ryni.frontend.fullname" -}}
{{- printf "%s-frontend" (include "ryni.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
MCP sidecar helpers.
*/}}
{{- define "ryni.mcp.fullname" -}}
{{- printf "%s-mcp" (include "ryni.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "ryni.mcp.selectorLabels" -}}
{{ include "ryni.selectorLabels" . }}
app.kubernetes.io/component: mcp
{{- end -}}

{{- define "ryni.mcp.secretName" -}}
{{- if .Values.mcp.secret.existingSecret -}}
{{- .Values.mcp.secret.existingSecret -}}
{{- else -}}
{{- include "ryni.mcp.fullname" . -}}
{{- end -}}
{{- end -}}

{{/*
Public MCP endpoint advertised to the browser. Empty when the chart cannot
derive one (no ingress and no explicit `mcp.url`); the UI then shows that MCP
is enabled but has no endpoint.
*/}}
{{- define "ryni.mcp.publicUrl" -}}
{{- if .Values.mcp.url -}}
{{- .Values.mcp.url | trimSuffix "/" -}}
{{- else if and .Values.mcp.enabled .Values.ingress.enabled .Values.ingress.hosts -}}
{{- $scheme := "http" -}}
{{- if .Values.ingress.tls -}}
{{- $scheme = "https" -}}
{{- end -}}
{{- printf "%s://%s/mcp" $scheme (first .Values.ingress.hosts).host -}}
{{- end -}}
{{- end -}}

{{/*
Origin of the MCP endpoint, used as OAuth issuer/allowed browser origin. Falls
back to the in-cluster service when no public URL is configured.
*/}}
{{- define "ryni.mcp.origin" -}}
{{- $public := include "ryni.mcp.publicUrl" . -}}
{{- if $public -}}
{{- $parsed := urlParse $public -}}
{{- printf "%s://%s" $parsed.scheme $parsed.host -}}
{{- else -}}
{{- printf "http://%s.%s.svc.cluster.local:%v" (include "ryni.mcp.fullname" .) .Values.namespace.name .Values.mcp.service.port -}}
{{- end -}}
{{- end -}}

{{- define "ryni.mcp.resourceUrl" -}}
{{- $public := include "ryni.mcp.publicUrl" . -}}
{{- if $public -}}
{{- $public -}}
{{- else -}}
{{- printf "%s/mcp" (include "ryni.mcp.origin" .) -}}
{{- end -}}
{{- end -}}

{{/*
PB Secret name (auto-generated one).
*/}}
{{- define "ryni.pocketbase.secretName" -}}
{{- if .Values.pocketbase.secret.existingSecret -}}
{{- .Values.pocketbase.secret.existingSecret -}}
{{- else -}}
{{- include "ryni.pocketbase.fullname" . -}}
{{- end -}}
{{- end -}}

{{/*
Default superuser credentials Secret name. Skipped when the operator
brings their own Secret via pocketbase.superuser.existingSecret.
*/}}
{{- define "ryni.pocketbase.superuserSecretName" -}}
{{- if .Values.pocketbase.superuser.existingSecret -}}
{{- .Values.pocketbase.superuser.existingSecret -}}
{{- else -}}
{{- include "ryni.pocketbase.fullname" . }}-superuser
{{- end -}}
{{- end -}}
