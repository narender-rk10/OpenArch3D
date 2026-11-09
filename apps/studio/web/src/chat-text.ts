/**
 * The simple Markdown models write in chat, as data. The page renders this as elements, never as
 * HTML, so nothing in a reply can run or inject markup. @deterministic
 */
export interface ChatInline {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

export type ChatBlock =
  | { kind: 'paragraph' | 'heading'; parts: ChatInline[] }
  | { kind: 'list'; ordered: boolean; items: ChatInline[][] };

export function parseInline(text: string): ChatInline[] {
  const parts: ChatInline[] = [];
  const pattern = /\*\*(.+?)\*\*|\*([^\s*](?:(?:\*\*.+?\*\*|[^*])*?[^\s*])?)\*(?!\*)/g;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) parts.push({ text: text.slice(at, match.index) });
    if (match[1] !== undefined) parts.push({ ...nested(match[1]), bold: true });
    else parts.push({ ...nested(match[2]!), italic: true });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** A label such as "*Note about **Marketing** tab*" keeps its words, without the inner marks. */
const nested = (text: string): ChatInline => ({ text: text.replace(/\*+/g, '') });

export function parseChatText(source: string): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', parts: parseInline(paragraph.join('\n')) });
    paragraph = [];
  };
  for (const line of source.split(/\r?\n/)) {
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    const item = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (line.trim() === '') {
      flush();
    } else if (heading) {
      flush();
      blocks.push({ kind: 'heading', parts: parseInline(heading[1]!.replace(/\s*#+\s*$/, '')) });
    } else if (item) {
      flush();
      const ordered = item[2] !== undefined;
      const last = blocks.at(-1);
      const parts = parseInline(item[3]!);
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(parts);
      else blocks.push({ kind: 'list', ordered, items: [parts] });
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}
