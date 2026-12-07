// Turns Jasper's Markdown into a Word document. Shared by export_docx (Jasper's
// own drafts) and write_file (documents saved to Downloads, Documents or
// Desktop). Only headings, bullets and paragraphs carry over.

export function markdownToPlainLine(line) {
  return String(line || '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

export class DocxPackageMissingError extends Error {}

export async function markdownToDocxBuffer({ title, content, description = 'Written by Jasper.' }) {
  let docx;
  try {
    docx = await import('docx');
  } catch {
    throw new DocxPackageMissingError('Word files need the docx package. Run npm install, then try again.');
  }
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } = docx;
  const paragraphs = String(content || '')
    .split(/\r?\n/)
    .map(line => {
      const raw = String(line || '');
      const text = markdownToPlainLine(raw);
      if (!text) return new Paragraph({ text: '' });
      if (/^#\s+/.test(raw)) return new Paragraph({ text, heading: HeadingLevel.HEADING_1 });
      if (/^##\s+/.test(raw)) return new Paragraph({ text, heading: HeadingLevel.HEADING_2 });
      if (/^###\s+/.test(raw)) return new Paragraph({ text, heading: HeadingLevel.HEADING_3 });
      if (/^[-*]\s+/.test(raw)) return new Paragraph({ children: [new TextRun(text)], bullet: { level: 0 } });
      return new Paragraph({ children: [new TextRun(text)] });
    });
  const document = new Document({
    creator: 'Jasper',
    title,
    description,
    sections: [{ properties: {}, children: paragraphs.length ? paragraphs : [new Paragraph({ text: title })] }],
  });
  return Packer.toBuffer(document);
}
