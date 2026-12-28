export interface ParsedMultipartFile {
  filename: string;
  contentType: string;
  data: Buffer;
}

export interface ParsedMultipartFormData {
  fields: Record<string, string>;
  files: Record<string, ParsedMultipartFile>;
}

const CRLF_CRLF = Buffer.from('\r\n\r\n', 'ascii');
const BOUNDARY_RE = /boundary=(?:"([^"]+)"|([^;\s]+))/i;
const NAME_RE = /name="([^"]+)"/i;
const FILENAME_RE = /filename="([^"]*)"/i;
const CONTENT_TYPE_RE = /^content-type:\s*(.+)$/im;

/**
 * Zero-dependency RFC 7578 multipart/form-data parser operating safely on binary Buffers.
 */
export function parseMultipartFormData(
  rawBody: Buffer,
  contentTypeHeader: string | undefined,
): ParsedMultipartFormData {
  if (!contentTypeHeader) {
    throw new Error('Missing Content-Type header for multipart/form-data request.');
  }
  const match = BOUNDARY_RE.exec(contentTypeHeader);
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary) {
    throw new Error('Missing multipart boundary parameter.');
  }

  const delimiter = Buffer.from(`--${boundary}`, 'ascii');
  const fields: Record<string, string> = {};
  const files: Record<string, ParsedMultipartFile> = {};

  let cursor = rawBody.indexOf(delimiter);
  while (cursor !== -1) {
    const partStart = cursor + delimiter.length;
    // Check closing "--" marker
    if (
      partStart + 1 < rawBody.length &&
      rawBody[partStart] === 45 &&
      rawBody[partStart + 1] === 45
    ) {
      break;
    }

    // Advance past CRLF or LF after delimiter
    let headerStart = partStart;
    if (rawBody[headerStart] === 13 && rawBody[headerStart + 1] === 10) {
      headerStart += 2;
    } else if (rawBody[headerStart] === 10) {
      headerStart += 1;
    }

    const nextDelimiter = rawBody.indexOf(delimiter, headerStart);
    if (nextDelimiter === -1) {
      break;
    }

    // Trim trailing CRLF/LF immediately preceding the next boundary delimiter
    let partEnd = nextDelimiter;
    if (partEnd >= 2 && rawBody[partEnd - 2] === 13 && rawBody[partEnd - 1] === 10) {
      partEnd -= 2;
    } else if (partEnd >= 1 && rawBody[partEnd - 1] === 10) {
      partEnd -= 1;
    }

    const part = rawBody.subarray(headerStart, Math.max(headerStart, partEnd));
    const sepIdx = part.indexOf(CRLF_CRLF);
    if (sepIdx !== -1) {
      const headerText = part.subarray(0, sepIdx).toString('utf8');
      const bodyBuffer = part.subarray(sepIdx + CRLF_CRLF.length);
      const nameMatch = NAME_RE.exec(headerText);
      const fieldName = nameMatch?.[1];
      if (fieldName) {
        const filenameMatch = FILENAME_RE.exec(headerText);
        if (filenameMatch) {
          const ctMatch = CONTENT_TYPE_RE.exec(headerText);
          files[fieldName] = {
            filename: filenameMatch[1] ?? 'upload.bin',
            contentType: ctMatch?.[1]?.trim() ?? 'application/octet-stream',
            data: Buffer.from(bodyBuffer),
          };
        } else {
          fields[fieldName] = bodyBuffer.toString('utf8');
        }
      }
    }

    cursor = nextDelimiter;
  }

  return { fields, files };
}
