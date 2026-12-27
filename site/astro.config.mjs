// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// https://astro.build/config
export default defineConfig({
	site: 'https://ryni.secanis.ch/',
	integrations: [
		starlight({
			title: 'RÝNI',
			logo: {
				dark: './src/assets/logo.png',
				light: './src/assets/logo-dark.png',
				alt: 'RÝNI',
				replacesTitle: true,
			},
			favicon: '/favicon.ico',
			customCss: ['./src/styles/custom.css'],
			social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/secanis/ryni' }],
			head: [
				{
					// Dark (Polar Night) is the default theme. Prime Starlight's
					// stored-theme key so a system that prefers light still lands
					// dark; an explicit user toggle to light is remembered.
					tag: 'script',
					content: `(() => {
						const t = localStorage.getItem('starlight-theme');
						document.documentElement.dataset.theme = t || 'dark';
						if (!t) localStorage.setItem('starlight-theme', 'dark');
					})();`,
				},
			],
			sidebar: [
				{
					label: 'Docs',
					items: [
						{ label: 'Overview', slug: 'docs' },
						{ label: 'Quick start', slug: 'docs/quickstart' },
						{ label: 'Tracking a website', slug: 'docs/tracking' },
						{ label: 'Instance telemetry', slug: 'docs/instance-telemetry' },
						{ label: 'Configuration', slug: 'docs/configuration' },
						{ label: 'Telemetry', slug: 'docs/telemetry' },
						{ label: 'Privacy & GDPR', slug: 'docs/privacy' },
						{ label: 'Helm', slug: 'docs/helm' },
						{ label: 'MCP', slug: 'docs/mcp' },
						{ label: 'SSO & backups', slug: 'docs/sso-and-backups' },
						{ label: 'Development', slug: 'docs/development' },
					],
				},
			],
		}),
	],
});
