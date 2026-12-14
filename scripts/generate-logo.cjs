// 从唯一 SVG 轮廓与主题配色生成深浅 SVG、透明 PNG 和 Windows 多尺寸图标。
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const { spawnSync } = require('node:child_process')
const root = resolve(__dirname, '..')

if (!process.versions.electron) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const result = spawnSync(require('electron'), [__filename], { cwd: root, env, stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const { app, BrowserWindow } = require('electron')
const profile = mkdtempSync(join(tmpdir(), 'parallax-logo-'))
app.setPath('userData', profile)
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const tokens = readFileSync(join(root, 'src/renderer/src/styles/tokens.css'), 'utf8')
  const palette = (part, index) => {
    const matches = [...tokens.matchAll(new RegExp(`--parallax-logo-${part}:\\s*(#[0-9a-f]+)`, 'gi'))]
    if (!matches[index]) throw new Error(`缺少 Logo 配色：${part}/${index}`)
    return matches[index][1]
  }
  const source = readFileSync(join(root, 'assets/logo.svg'), 'utf8')
  for (const part of ['back', 'front']) {
    if (!source.includes(`class="logo-${part}" fill="`)) throw new Error(`Logo 缺少几何面：${part}`)
  }
  const themed = index => source.replace(/class="logo-(back|front)" fill="[^"]+"/g,
    (_, part) => `class="logo-${part}" fill="${palette(part, index)}"`)
  const light = themed(1)
  writeFileSync(join(root, 'assets/logo.svg'), light, 'utf8')
  writeFileSync(join(root, 'assets/logo-w.svg'), themed(0), 'utf8')
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } })
  await window.loadURL('data:text/html,<meta charset="utf-8">')
  const sizes = [16, 24, 32, 48, 64, 128, 256, 512]
  const images = await window.webContents.executeJavaScript(`(async () => {
    const image = new Image()
    image.src = ${JSON.stringify('data:image/svg+xml;base64,' + Buffer.from(light).toString('base64'))}
    await image.decode()
    return ${JSON.stringify(sizes)}.map(size => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      canvas.getContext('2d').drawImage(image, 0, 0, size, size)
      return canvas.toDataURL('image/png').split(',')[1]
    })
  })()`)
  const pngs = images.map(data => Buffer.from(data, 'base64'))
  writeFileSync(join(root, 'assets/logo.png'), pngs.at(-1))
  // ICO 容纳多个透明 PNG 图像，覆盖系统小图标与高 DPI 显示。
  const count = sizes.length - 1
  const header = Buffer.alloc(6 + count * 16)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)
  let offset = header.length
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16
    header[entry] = header[entry + 1] = sizes[i] === 256 ? 0 : sizes[i]
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(pngs[i].length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += pngs[i].length
  }
  writeFileSync(join(root, 'assets/logo.ico'), Buffer.concat([header, ...pngs.slice(0, count)]))
  console.log('已生成深浅 SVG、512px PNG、16/24/32/48/64/128/256px ICO')
  window.destroy()
}).catch(error => { console.error(error); app.exit(1) }).finally(() => app.quit())
app.on('quit', () => {
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* 系统稍后释放临时文件。 */ }
})
