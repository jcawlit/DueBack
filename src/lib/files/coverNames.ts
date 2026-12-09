/**
 * What a cached cover is called, and which ones a rescan may delete.
 *
 * Small, pure and separate because the rule it encodes is invisible when it
 * breaks. Thumbnails are named `<bookId>.<token>.jpg`, and clearing a book's
 * covers works by deleting everything that starts with the book's id — which
 * is how storing new artwork replaces old without knowing its name.
 *
 * A cover the listener picked is in that same directory under that same
 * prefix, so the next scan to find artwork on the drive would delete it while
 * the book's correction went on naming it. The result is a book with no
 * picture and nothing on screen to say why, days after the edit, with no
 * error anywhere. Hence the mark, and hence the test.
 */

/** Set in the file name of a cover the listener picked themselves. */
export const USER_COVER_MARK = '.user.';

export function coverName(bookId: string, token: string, picked: boolean): string {
  return `${bookId}${picked ? USER_COVER_MARK : '.'}${token}.jpg`;
}

/** True when this file is a cover the given book's listener picked. */
export function isUserCover(fileName: string, bookId: string): boolean {
  return fileName.startsWith(`${bookId}${USER_COVER_MARK}`);
}

/**
 * Whether a file in the covers directory should be deleted while clearing
 * `bookId`'s thumbnails.
 *
 * `keep` is the cover just written, which must survive. `includeUser` is set
 * only when the book is being forgotten — the one time a picked cover should
 * go, because the book it belonged to is leaving the library.
 */
export function shouldSweep(
  fileName: string,
  bookId: string,
  keep?: string,
  includeUser = false,
): boolean {
  // The separator matters: without it, clearing book "ab" would delete the
  // covers of book "abc".
  if (!fileName.startsWith(`${bookId}.`)) return false;
  if (fileName === keep) return false;
  if (!includeUser && isUserCover(fileName, bookId)) return false;
  return true;
}

/**
 * True when `bytes` starts with a raster image signature Android's image
 * decoder can actually render (JPEG, PNG, WebP or GIF).
 *
 * Servers and reverse proxies occasionally answer a cover request with 200 OK
 * and an SVG placeholder, an HTML error page or an empty body. Without this
 * check `storeCover`'s fallback path wrote those bytes under a `.jpg` name and
 * recorded `cover_file` in the database, leaving the book permanently stuck on
 * the generated fallback cover because refreshes thought it already had art.
 */
export function isImageBytes(bytes: Uint8Array): boolean {
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return true;
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  // GIF: GIF87a or GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return true;
  }
  return false;
}
