// 照片应用设计稿：使用项目 Logo 的真实轮廓，暂不替换生产图标。
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const folder = dirname(fileURLToPath(import.meta.url))
const root = resolve(folder, '../../..')
const tokens = readFileSync(resolve(root, 'src/renderer/src/styles/tokens.css'), 'utf8')
const token = (name, index = 0) => [...tokens.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-f]+)`, 'gi'))][index]?.[1]
const logo = readFileSync(resolve(root, 'assets/logo.svg'), 'utf8')
const paths = [...logo.matchAll(/<path class="logo-(back|front)" fill="[^"]+" d="([^"]+)"\s*\/>/g)]
if (paths.length !== 2) throw new Error('系统 Logo 必须包含两个标准几何面')
const badge = (theme, mask = false) => paths.map(([, part, d]) => `<path d="${d}" fill="${mask ? 'black' : token(`parallax-logo-${part}`, theme === 'light' ? 1 : 0)}"${mask ? ' stroke="black" stroke-width="4.5" stroke-linejoin="round"' : ''}/>`).join('')
for (const theme of ['light', 'dark']) {
  const ink = token('agent-chrome-ink', theme === 'dark' ? 1 : 0)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 128 128" fill="none" role="img" aria-labelledby="title desc">
  <title id="title">Parallax 照片应用 · 视差画框</title>
  <desc id="desc">画框内的太阳与山峰代表照片，右下角嵌入蓝绿视差标志。</desc>
  <defs><mask id="badge-gap" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128"><rect width="128" height="128" fill="white"/><g transform="translate(77 74) scale(1.4)">${badge(theme, true)}</g></mask></defs>
  <g mask="url(#badge-gap)" fill="${ink}">
    <rect x="12" y="19" width="96" height="82" rx="11" fill="none" stroke="${ink}" stroke-width="7"/>
    <circle cx="39" cy="43" r="7"/>
    <path d="M23 85L47 57Q49 55 51 57L66 73L78 60Q80 58 82 60L99 85Z"/>
  </g>
  <g transform="translate(77 74) scale(1.4)">${badge(theme)}</g>
</svg>
`
  writeFileSync(resolve(folder, `photo-${theme}.svg`), svg)
}
const panel = theme => `<section class="theme" data-theme="${theme}" style="--summon-card-bg:${token('summon-card-bg', theme === 'light' ? 1 : 0)};--agent-chrome-ink:${token('agent-chrome-ink', theme === 'dark' ? 1 : 0)};--agent-chrome-muted:${token('agent-chrome-muted', theme === 'dark' ? 1 : 0)}"><h2>${theme === 'light' ? '浅色背景' : '深色背景'}</h2><img class="hero" src="photo-${theme}.svg" alt="照片应用 Logo"><div class="sizes">${[16,24,32,48,64].map(size=>`<figure><img src="photo-${theme}.svg" width="${size}" height="${size}" alt="${size} 像素图标"><figcaption>${size}px</figcaption></figure>`).join('')}</div></section>`
writeFileSync(resolve(folder, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>照片应用 Logo · 视差画框</title><link rel="stylesheet" href="../../../src/renderer/src/styles/tokens.css"><style>*{box-sizing:border-box}body{margin:0;background:var(--surface);font:14px var(--font-ui);color:var(--ink)}main{display:grid;grid-template-columns:1fr 1fr;min-height:540px}.theme{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;padding:32px;background:var(--summon-card-bg);color:var(--agent-chrome-ink)}h2{font-size:14px;font-weight:400;margin:0}.hero{width:240px;height:240px}.sizes{display:flex;gap:22px;align-items:flex-end;height:94px}figure{margin:0;text-align:center;min-width:32px}figure img{display:block;margin:0 auto 12px}figcaption{font-size:12px;color:var(--agent-chrome-muted)}@media(max-width:640px){main{grid-template-columns:1fr}}</style><main>${panel('light')}${panel('dark')}</main></html>`)
console.log('已生成照片应用 SVG 与预览页：design/photo-logo/v1/index.html')
