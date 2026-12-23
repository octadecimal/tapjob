import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { THEME_COLORS } from './state/theme-store';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(webRoot, 'public');

const ManifestSchema = z.object({
  id: z.literal('/'),
  name: z.literal('Tapjob'),
  short_name: z.literal('Tapjob'),
  start_url: z.literal('/'),
  scope: z.literal('/'),
  display: z.literal('standalone'),
  background_color: z.literal('#251E42'),
  theme_color: z.literal('#251E42'),
  icons: z.array(
    z.object({
      src: z.string(),
      sizes: z.string(),
      type: z.literal('image/png'),
      purpose: z.enum(['any', 'maskable']),
    }),
  ),
});

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const;

describe('install manifest and PWA icons', () => {
  it('links manifest, icons, and standalone metadata in index.html', () => {
    const html = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8');

    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('<meta name="theme-color" content="#F6F3FF" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="default" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Tapjob" />');
    expect(html).toContain('<meta name="mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />');
    expect(html).toContain(
      '<link rel="apple-touch-icon" sizes="180x180" href="/icons/tapjob-apple-touch-180.png" />',
    );
  });

  it('keeps pre-paint theme-color script and CSS --background tokens aligned with THEME_COLORS', () => {
    const html = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8');
    const inlineScriptMatch = /<script>\s*\(function \(\) \{([\s\S]*?)\}\)\(\);\s*<\/script>/.exec(
      html,
    );
    expect(inlineScriptMatch).not.toBeNull();
    const inlineScript = inlineScriptMatch?.[1] ?? '';

    expect(inlineScript).toContain('meta[name="theme-color"]');
    expect(inlineScript).toContain(THEME_COLORS.dark);
    expect(inlineScript).toContain(THEME_COLORS.light);

    const tokensCss = fs.readFileSync(path.join(webRoot, 'src', 'styles', 'tokens.css'), 'utf8');
    const rootBlockMatch = /:root\s*\{([\s\S]*?)\}/.exec(tokensCss);
    const darkBlockMatch = /:root\[data-theme="dark"\]\s*\{([\s\S]*?)\}/.exec(tokensCss);

    expect(rootBlockMatch?.[1]).toContain(`--background: ${THEME_COLORS.light};`);
    expect(darkBlockMatch?.[1]).toContain(`--background: ${THEME_COLORS.dark};`);
  });

  it('provides a valid standalone web app manifest with required icons', () => {
    const raw: unknown = JSON.parse(
      fs.readFileSync(path.join(publicDir, 'manifest.webmanifest'), 'utf8'),
    );
    const manifest = ManifestSchema.parse(raw);

    expect(manifest.icons).toEqual([
      { src: '/icons/tapjob-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/tapjob-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: '/icons/tapjob-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ]);
  });

  it.each([
    { file: 'icons/tapjob-192.png', width: 192, height: 192 },
    { file: 'icons/tapjob-512.png', width: 512, height: 512 },
    { file: 'icons/tapjob-maskable-512.png', width: 512, height: 512 },
    { file: 'icons/tapjob-apple-touch-180.png', width: 180, height: 180 },
  ])('verifies PNG signature and dimensions for $file', ({ file, width, height }) => {
    const buffer = fs.readFileSync(path.join(publicDir, file));

    expect(Array.from(buffer.subarray(0, 8))).toEqual([...PNG_SIGNATURE]);
    expect(buffer.readUInt32BE(16)).toBe(width);
    expect(buffer.readUInt32BE(20)).toBe(height);
  });
});
