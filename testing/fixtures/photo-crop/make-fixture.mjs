// 生成 crop-src.bmp：200×100，左半纯红、右半纯蓝（24 位 BMP、无压缩、无行填充）。
// 剪裁用例只依赖「尺寸 + 左右颜色分区」这两个确定性事实。
// 重新生成：node testing/fixtures/photo-crop/make-fixture.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const W = 200
const H = 100
const ROW = W * 3 // 600 ≡ 0 (mod 4)：每行字节数已是 4 的倍数，无需填充
const PIXELS = ROW * H
const HEADER = 54

const buffer = Buffer.alloc(HEADER + PIXELS)
buffer.write('BM', 0, 'ascii')
buffer.writeUInt32LE(HEADER + PIXELS, 2) // 文件大小
buffer.writeUInt32LE(HEADER, 10) // 像素数据偏移
buffer.writeUInt32LE(40, 14) // BITMAPINFOHEADER 大小
buffer.writeInt32LE(W, 18)
buffer.writeInt32LE(H, 22) // 正值：行序自下而上（左右分色上下对称，无影响）
buffer.writeUInt16LE(1, 26) // 颜色平面数
buffer.writeUInt16LE(24, 28) // 位深
buffer.writeUInt32LE(0, 30) // BI_RGB 无压缩
buffer.writeUInt32LE(PIXELS, 34)
buffer.writeUInt32LE(2835, 38) // 水平分辨率（72 DPI）
buffer.writeUInt32LE(2835, 42)

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const offset = HEADER + y * ROW + x * 3
    const red = x < W / 2
    buffer[offset] = red ? 0 : 255 // B
    buffer[offset + 1] = 0 // G
    buffer[offset + 2] = red ? 255 : 0 // R
  }
}

const here = dirname(fileURLToPath(import.meta.url))
mkdirSync(here, { recursive: true })
writeFileSync(join(here, 'crop-src.bmp'), buffer)
console.log(`已生成 ${join(here, 'crop-src.bmp')}（${W}×${H}，${buffer.length} 字节）`)
