import AdmZip from 'adm-zip';

export interface ValidatedFileType {
  mimeType: string;
  extension: string;
  category: 'pdf' | 'image' | 'office' | 'text';
}

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.docx', '.xlsx', '.txt']);

function startsWithBytes(buf: Buffer, bytes: number[]): boolean {
  if (buf.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buf[i] !== bytes[i]) return false;
  }
  return true;
}

function isProbablyPlainUtf8Text(buf: Buffer): boolean {
  if (buf.length === 0) return false;
  // Reject NUL bytes or control characters other than \t, \n, \r
  for (let i = 0; i < Math.min(buf.length, 8192); i++) {
    const b = buf[i]!;
    if (b === 0) return false;
    if (b < 32 && b !== 9 && b !== 10 && b !== 13) return false;
  }
  // Reject Windows PE executable ("MZ") or ELF ("\x7fELF") or Mach-O or shebang scripts disguised as .txt
  if (buf[0] === 0x4d && buf[1] === 0x5a) return false;
  if (startsWithBytes(buf, [0x7f, 0x45, 0x4c, 0x46])) return false;
  return true;
}

/**
 * Validates file signature (magic bytes) independently of client-supplied MIME or extension.
 * Rejects renamed executables (e.g. MZ / ELF / Mach-O / script headers renamed to .pdf or .png).
 */
export function detectAndValidateFileType(
  buffer: Buffer,
  originalName: string,
  claimedMime?: string,
): ValidatedFileType | null {
  if (!buffer || buffer.length === 0) return null;

  const lowerName = originalName.toLowerCase();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return null;
  }

  // Explicitly block PE/MZ, ELF, Mach-O, Java class / Mach-O fat binary signatures up-front
  if (
    (buffer[0] === 0x4d && buffer[1] === 0x5a) || // MZ (Windows PE/EXE/DLL)
    startsWithBytes(buffer, [0x7f, 0x45, 0x4c, 0x46]) || // ELF
    startsWithBytes(buffer, [0xca, 0xfe, 0xba, 0xbe]) ||
    startsWithBytes(buffer, [0xcf, 0xfa, 0xed, 0xfe])
  ) {
    return null;
  }

  // PDF: "%PDF-" (25 50 44 46 2D)
  if (ext === '.pdf' && startsWithBytes(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return { mimeType: 'application/pdf', extension: 'pdf', category: 'pdf' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (ext === '.png' && startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mimeType: 'image/png', extension: 'png', category: 'image' };
  }

  // JPEG: FF D8 FF
  if ((ext === '.jpg' || ext === '.jpeg') && startsWithBytes(buffer, [0xff, 0xd8, 0xff])) {
    return { mimeType: 'image/jpeg', extension: 'jpg', category: 'image' };
  }

  // DOCX / XLSX: ZIP header PK\x03\x04 + required OOXML internal manifest entries
  if ((ext === '.docx' || ext === '.xlsx') && startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04])) {
    try {
      const zip = new AdmZip(buffer);
      const entryNames = new Set(zip.getEntries().map((e) => e.entryName));
      if (!entryNames.has('[Content_Types].xml')) return null;

      if (ext === '.docx' && entryNames.has('word/document.xml')) {
        return {
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          extension: 'docx',
          category: 'office',
        };
      }
      if (ext === '.xlsx' && entryNames.has('xl/workbook.xml')) {
        return {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          extension: 'xlsx',
          category: 'office',
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  // Plain text
  if (
    ext === '.txt' &&
    (!claimedMime || claimedMime.startsWith('text/plain') || claimedMime === 'application/octet-stream') &&
    isProbablyPlainUtf8Text(buffer)
  ) {
    return { mimeType: 'text/plain; charset=utf-8', extension: 'txt', category: 'text' };
  }

  return null;
}

export function sanitizeDisplayFilename(rawName: string): string {
  const base = rawName.split(/[/\\]/).pop() || 'document';
  // Strip control characters and dangerous path chars
  const cleaned = base.replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_').trim();
  return cleaned.slice(0, 180) || 'document';
}
