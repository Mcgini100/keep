/** The bullet points under "What's new" in a release's notes. */
export function whatsNew(notes: string | null | undefined, max = 6): string[] {
  const section = /^##\s*What.s new\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(notes ?? '');
  if (!section) return [];
  return section[1]
    .split(/\r?\n/)
    .map((line) => /^\s*[-*]\s+(.+)$/.exec(line)?.[1].trim())
    .filter((line): line is string => !!line)
    .slice(0, max);
}
