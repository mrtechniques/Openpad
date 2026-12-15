import { jsPDF } from 'jspdf';
import TurndownService from 'turndown';
import type { EditorMode } from '../../shared/types.ts';

function safeFilename(title: string, ext: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${cleaned || 'openpad-note'}.${ext}`;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function convertToMarkdown(
  title: string,
  editorMode: EditorMode,
  plainText: string,
  richHtml: string,
): string {
  if (editorMode === 'PLAIN') {
    return `# ${title}\n\n${plainText}`;
  }

  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });

  // Preserve underline cleanly
  turndown.addRule('underline', {
    filter: ['u'],
    replacement: (content) => `<u>${content}</u>`,
  });

  const body = richHtml.trim() ? turndown.turndown(richHtml) : plainText;
  return `# ${title}\n\n${body}`;
}

export function exportAsTxt(title: string, plainText: string): void {
  const content = `${title}\n${'='.repeat(Math.min(title.length, 60))}\n\n${plainText}`;
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  triggerDownload(blob, safeFilename(title, 'txt'));
}

export function exportAsMarkdown(
  title: string,
  editorMode: EditorMode,
  plainText: string,
  richHtml: string,
): void {
  const markdown = convertToMarkdown(title, editorMode, plainText, richHtml);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  triggerDownload(blob, safeFilename(title, 'md'));
}

export function exportAsPdf(
  title: string,
  editorMode: EditorMode,
  plainText: string,
  richHtml: string,
): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 52;
  const maxWidth = pageWidth - margin * 2;
  let y = 56;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - margin) {
      doc.addPage();
      y = 56;
    }
  };

  // Document title header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42);
  const titleLines = doc.splitTextToSize(title || 'Untitled Pad', maxWidth) as string[];
  for (const line of titleLines) {
    ensureSpace(24);
    doc.text(line, margin, y);
    y += 24;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`Exported from OpenPad · ${new Date().toLocaleString()}`, margin, y);
  y += 14;

  doc.setDrawColor(226, 232, 240);
  doc.line(margin, y, pageWidth - margin, y);
  y += 22;

  if (editorMode === 'PLAIN' || !richHtml.trim()) {
    doc.setFont('courier', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(30, 41, 59);
    const paragraphs = (plainText || '').split('\n');
    for (const para of paragraphs) {
      if (para === '') {
        ensureSpace(14);
        y += 14;
        continue;
      }
      const wrapped = doc.splitTextToSize(para, maxWidth) as string[];
      for (const line of wrapped) {
        ensureSpace(15);
        doc.text(line, margin, y);
        y += 15;
      }
    }
    doc.save(safeFilename(title, 'pdf'));
    return;
  }

  // Parse sanitized rich HTML structure via DOMParser for accurate PDF typography
  const parser = new DOMParser();
  const parsed = parser.parseFromString(richHtml, 'text/html');
  const blocks = Array.from(parsed.body.children);

  if (blocks.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.setTextColor(30, 41, 59);
    const wrapped = doc.splitTextToSize(plainText || '', maxWidth) as string[];
    for (const line of wrapped) {
      ensureSpace(16);
      doc.text(line, margin, y);
      y += 16;
    }
    doc.save(safeFilename(title, 'pdf'));
    return;
  }

  const writeWrapped = (
    text: string,
    opts: {
      font?: 'helvetica' | 'courier';
      style?: 'normal' | 'bold' | 'italic';
      size?: number;
      lineHeight?: number;
      indent?: number;
      color?: [number, number, number];
      gapAfter?: number;
    },
  ) => {
    const font = opts.font || 'helvetica';
    const style = opts.style || 'normal';
    const size = opts.size || 11;
    const lineHeight = opts.lineHeight || 16;
    const indent = opts.indent || 0;
    const color = opts.color || [30, 41, 59];

    doc.setFont(font, style);
    doc.setFontSize(size);
    doc.setTextColor(color[0], color[1], color[2]);

    const lines = doc.splitTextToSize(text, maxWidth - indent) as string[];
    for (const line of lines) {
      ensureSpace(lineHeight);
      doc.text(line, margin + indent, y);
      y += lineHeight;
    }
    y += opts.gapAfter ?? 6;
  };

  for (const el of blocks) {
    const tag = el.tagName.toLowerCase();
    const textContent = (el.textContent || '').trim();
    if (!textContent && tag !== 'pre') continue;

    if (tag === 'h1') {
      y += 4;
      writeWrapped(textContent, { style: 'bold', size: 16, lineHeight: 22, gapAfter: 8 });
    } else if (tag === 'h2') {
      y += 3;
      writeWrapped(textContent, { style: 'bold', size: 13.5, lineHeight: 19, gapAfter: 6 });
    } else if (tag === 'h3') {
      writeWrapped(textContent, { style: 'bold', size: 11.5, lineHeight: 17, gapAfter: 5 });
    } else if (tag === 'blockquote') {
      writeWrapped(`"${textContent}"`, {
        style: 'italic',
        size: 11,
        indent: 14,
        color: [71, 85, 105],
        gapAfter: 8,
      });
    } else if (tag === 'pre') {
      const codeLines = (el.textContent || '').split('\n');
      for (const cl of codeLines) {
        writeWrapped(cl || ' ', {
          font: 'courier',
          size: 9.5,
          lineHeight: 13.5,
          indent: 10,
          color: [15, 23, 42],
          gapAfter: 0,
        });
      }
      y += 8;
    } else if (tag === 'ul') {
      const items = Array.from(el.querySelectorAll('li'));
      for (const li of items) {
        writeWrapped(`•  ${(li.textContent || '').trim()}`, { indent: 12, gapAfter: 3 });
      }
      y += 4;
    } else if (tag === 'ol') {
      const items = Array.from(el.querySelectorAll('li'));
      items.forEach((li, idx) => {
        writeWrapped(`${idx + 1}.  ${(li.textContent || '').trim()}`, { indent: 12, gapAfter: 3 });
      });
      y += 4;
    } else {
      writeWrapped(textContent, { gapAfter: 7 });
    }
  }

  doc.save(safeFilename(title, 'pdf'));
}
