import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import salon from './src/data/salon.json' with { type: 'json' };

// Until salon.siteUrl is set, use the address Railway gives the site.
const railway = process.env.RAILWAY_PUBLIC_DOMAIN;
const site = salon.siteUrl || (railway && `https://${railway}`) || undefined;

export default defineConfig({ site, vite: { plugins: [tailwindcss()] } });
