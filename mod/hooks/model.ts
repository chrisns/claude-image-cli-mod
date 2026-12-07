import { describe, extract } from './osc1337.ts'

type Block = { type: string; [field: string]: unknown }

/**
 * Cut every inline image out of one string; the same string comes back when there is none.
 *
 * `kept` is the key under which the helper's `stash` keeps the images: each note
 * carries it, so the row, drawn from this text, finds its pictures again.
 */
export function strip(text: string, kept?: string): string {
  const note = kept === undefined ? PREVIEW : `${PREVIEW}; kept as ${kept}`

  // A download (inline=0) is never drawn: its note says so, and is left as it is.
  return extract(text, image => (image.isInline ? describe(image).replace(/]$/, `, data left out; ${note}]`) : describe(image)), SHOWN_CUT).text
}

const KEPT = /; kept as ([0-9a-f]{16})\]/g

/** The stash keys that the notes of a stripped text carry, each once. */
export function keptKeys(text: string): string[] {
  return [...new Set([...text.matchAll(KEPT)].map(match => match[1] as string))]
}

/** Each text of a tool result's content: the strings that `stripBlocks` rewrites. */
export function blockTexts(content: readonly Block[]): string[] {
  return content.flatMap(block => {
    if (block.type !== 'tool_result') {
      return []
    }

    const inner = block.content

    if (typeof inner === 'string') {
      return [inner]
    }

    return Array.isArray(inner)
      ? (inner as Block[]).flatMap(part => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
      : []
  })
}

// What the model is told the user sees. The note is written before any draw, and
// a draw can fail (no decoder, a format the helper refuses) or never happen (a
// surface the mod does not draw on): it claims no more than the mod can promise.
const PREVIEW = 'the user sees a preview if their terminal can draw it'

/** The note for image data that a size limit cut off: the mod reads it whole from the saved output. */
export const SHOWN_CUT = `[inline image data left out here; ${PREVIEW}]`

/**
 * Rewrite the content of a tool result so that no image data is in it.
 *
 * Returns the same array when there is nothing to cut, so a caller can tell
 * that no rewrite is needed.
 */
export function stripBlocks(content: readonly Block[], keyOf: (text: string) => string | undefined = () => undefined): readonly Block[] {
  let changed = false

  const next = content.map((block): Block => {
    if (block.type !== 'tool_result') {
      return block
    }

    const inner = block.content

    if (typeof inner === 'string') {
      const text = strip(inner, keyOf(inner))
      changed ||= text !== inner

      return text === inner ? block : { ...block, content: text }
    }

    if (Array.isArray(inner)) {
      const parts = (inner as Block[]).map((part): Block => {
        if (part.type !== 'text' || typeof part.text !== 'string') {
          return part
        }

        const text = strip(part.text, keyOf(part.text))
        changed ||= text !== part.text

        return text === part.text ? part : { ...part, text }
      })

      return { ...block, content: parts }
    }

    return block
  })

  return changed ? next : content
}
