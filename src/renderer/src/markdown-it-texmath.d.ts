declare module 'markdown-it-texmath' {
  import type MarkdownIt from 'markdown-it'
  import type { KatexOptions } from 'katex'

  interface TexmathOptions {
    engine?: typeof import('katex')
    delimiters?: 'dollars' | 'brackets' | 'doxygen' | 'gitlab' | 'julia' | 'kramdown' | 'beg_end'
    outerSpace?: boolean
    katexOptions?: KatexOptions
  }

  function texmath(md: MarkdownIt, options?: TexmathOptions): void
  export default texmath
}
