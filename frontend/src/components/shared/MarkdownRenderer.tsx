import React, { useState } from 'react'
import { Copy, Check, Terminal } from 'lucide-react'
import { tokenizeCodeLine } from '@/utils/investigator'

interface MarkdownRendererProps {
  content: string
  className?: string
}

type Block =
  | { type: 'code'; language: string; content: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'heading'; level: number; text: string }
  | { type: 'blockquote'; text: string }
  | { type: 'hr' }
  | { type: 'list-item'; text: string; prefix?: string }
  | { type: 'paragraph'; text: string }

export function MarkdownRenderer({ content, className = '' }: MarkdownRendererProps) {
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null)

  const handleCopy = async (code: string, index: number) => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(code)
      } else {
        const el = document.createElement('textarea')
        el.value = code
        el.style.position = 'fixed'
        el.style.opacity = '0'
        document.body.appendChild(el)
        el.focus()
        el.select()
        document.execCommand('copy')
        document.body.removeChild(el)
      }
      setCopiedIndex(index)
      setTimeout(() => setCopiedIndex(null), 2000)
    } catch {
      // Ignore clipboard failures
    }
  }

  // Parse markdown content into structured blocks
  const parseBlocks = (raw: string): Block[] => {
    const lines = raw.split('\n')
    const blocks: Block[] = []
    let i = 0

    while (i < lines.length) {
      const line = lines[i]

      // Code block
      if (line.trim().startsWith('```')) {
        const lang = line.trim().slice(3).trim() || 'code'
        const codeLines: string[] = []
        i++
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i])
          i++
        }
        i++ // Skip closing ```
        blocks.push({
          type: 'code',
          language: lang,
          content: codeLines.join('\n'),
        })
        continue
      }

      // Markdown Table
      if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
        const tableLines: string[] = []
        while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
          tableLines.push(lines[i].trim())
          i++
        }

        if (tableLines.length >= 2) {
          const splitRow = (rowStr: string) =>
            rowStr
              .slice(1, -1)
              .split('|')
              .map((c) => c.trim())

          const headers = splitRow(tableLines[0])
          // Check if second line is separator |---|---|
          const hasSeparator = tableLines[1].includes('---')
          const dataRows = (hasSeparator ? tableLines.slice(2) : tableLines.slice(1)).map(splitRow)

          blocks.push({
            type: 'table',
            headers,
            rows: dataRows,
          })
          continue
        }
      }

      // Horizontal rule
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
        blocks.push({ type: 'hr' })
        i++
        continue
      }

      // Headings (# through ####)
      const headingMatch = line.match(/^(#{1,4})\s+(.*)$/)
      if (headingMatch) {
        blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2].trim() })
        i++
        continue
      }

      // Blockquote
      if (line.trim().startsWith('> ')) {
        const quoteLines: string[] = []
        while (i < lines.length && lines[i].trim().startsWith('> ')) {
          quoteLines.push(lines[i].trim().slice(2).trim())
          i++
        }
        blocks.push({ type: 'blockquote', text: quoteLines.join(' ') })
        continue
      }

      // Lists (- or * or 1.)
      if (line.trim().startsWith('- ') || line.trim().startsWith('* ')) {
        blocks.push({ type: 'list-item', text: line.trim().slice(2).trim() })
        i++
        continue
      }
      const numMatch = line.trim().match(/^(\d+)\.\s+(.*)$/)
      if (numMatch) {
        blocks.push({ type: 'list-item', prefix: `${numMatch[1]}.`, text: numMatch[2].trim() })
        i++
        continue
      }

      // Empty line
      if (!line.trim()) {
        i++
        continue
      }

      // Paragraph
      blocks.push({ type: 'paragraph', text: line })
      i++
    }

    return blocks
  }

  // Render inline spans (**bold**, *italic*, `code`, plain)
  const renderInline = (text: string): React.ReactNode => {
    const parts = text.split(/(\*\*.*?\*\*|`.*?`|\*[^*\n]+?\*)/g)

    return parts.map((part, idx) => {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return (
          <strong key={idx} className="font-semibold text-cp-text">
            {part.slice(2, -2)}
          </strong>
        )
      }
      if (part.startsWith('*') && part.endsWith('*') && !part.startsWith('**') && part.length > 2) {
        return (
          <em key={idx} className="italic text-cp-text/90">
            {part.slice(1, -1)}
          </em>
        )
      }
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        const codeText = part.slice(1, -1)
        const isChip = codeText.startsWith('[') && codeText.endsWith(']')
        return (
          <code
            key={idx}
            className={`font-mono px-1.5 py-0.5 rounded text-[11px] ${
              isChip
                ? 'bg-purple-500/15 text-purple-300 font-medium border border-purple-500/30'
                : 'bg-cp-elevated text-cp-text border border-cp-border/70'
            }`}
          >
            {codeText}
          </code>
        )
      }
      return part
    })
  }

  const blocks = parseBlocks(content)

  return (
    <div className={`space-y-3 font-sans text-[13px] leading-relaxed text-cp-text ${className}`}>
      {blocks.map((block, index) => {
        if (block.type === 'hr') {
          return <hr key={index} className="my-3 border-cp-border/70" />
        }

        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={index}
              className="border-l-2 border-purple-500/50 bg-cp-secondary/50 px-3 py-2 rounded-r-md text-xs text-cp-text-secondary italic"
            >
              {renderInline(block.text)}
            </blockquote>
          )
        }

        if (block.type === 'heading') {
          const sizeClass =
            block.level === 1
              ? 'text-base font-semibold mt-4 mb-1.5'
              : block.level === 2
                ? 'text-sm font-semibold mt-4 mb-1.5'
                : 'text-[13px] font-semibold mt-3 mb-1'
          return (
            <div
              key={index}
              className={`flex items-center gap-2 border-l-2 border-purple-500 pl-2.5 text-cp-text tracking-tight ${sizeClass}`}
            >
              <span>{renderInline(block.text)}</span>
            </div>
          )
        }

        if (block.type === 'code') {
          const codeLines = block.content.split('\n')
          return (
            <div
              key={index}
              className="my-3 max-w-full overflow-hidden rounded-lg border border-cp-border bg-cp-secondary"
            >
              <div className="flex items-center justify-between border-b border-cp-border/70 bg-cp-elevated/60 px-3 py-1.5 text-[11px] font-mono text-cp-text-secondary">
                <span className="flex items-center gap-1.5 font-semibold uppercase text-purple-400">
                  <Terminal className="h-3 w-3" />
                  {block.language}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(block.content, index)}
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-cp-text-secondary hover:text-cp-text hover:bg-cp-elevated transition-colors"
                >
                  {copiedIndex === index ? (
                    <>
                      <Check className="h-3 w-3 text-cp-healthy" />
                      <span className="text-[10px] text-cp-healthy">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span className="text-[10px]">Copy</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="p-3 font-mono text-[11px] leading-relaxed text-cp-text overflow-x-auto selection:bg-purple-500/30">
                <code>
                  {codeLines.map((line, lIdx) => (
                    <span key={lIdx} className="block whitespace-pre">
                      {tokenizeCodeLine(line).map((tok, tIdx) => (
                        <span key={tIdx} className={tok.className}>
                          {tok.text}
                        </span>
                      ))}
                      {line === '' ? '\u00A0' : null}
                    </span>
                  ))}
                </code>
              </pre>
            </div>
          )
        }

        if (block.type === 'table') {
          return (
            <div
              key={index}
              className="my-3 max-w-full overflow-x-auto rounded-lg border border-cp-border bg-cp-secondary/50"
            >
              <table className="w-full text-left font-mono text-[11px]">
                <thead className="border-b border-cp-border bg-cp-elevated/70 text-cp-text-secondary uppercase">
                  <tr>
                    {block.headers.map((h, hIdx) => (
                      <th key={hIdx} className="py-2 px-3 font-semibold text-cp-text">
                        {renderInline(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-cp-border/50">
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-cp-elevated/40 transition-colors">
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="py-2 px-3 text-cp-text font-normal">
                          {renderInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }

        if (block.type === 'list-item') {
          return (
            <div key={index} className="flex items-start gap-2.5 pl-1">
              {block.prefix ? (
                <span className="shrink-0 font-mono text-[11px] text-purple-400 font-semibold">
                  {block.prefix}
                </span>
              ) : (
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-purple-400" />
              )}
              <div className="flex-1">{renderInline(block.text)}</div>
            </div>
          )
        }

        return (
          <p key={index} className="text-cp-text leading-relaxed">
            {renderInline(block.text)}
          </p>
        )
      })}
    </div>
  )
}
export default MarkdownRenderer

