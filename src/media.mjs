import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, link, lstat, mkdir, readFile, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import Busboy from 'busboy';
import sharp from 'sharp';
import { agentUploadedCoverInput, isSlug, RequestError, text } from './content.mjs';

const maximumFileBytes = 5 * 1024 * 1024;
const maximumRequestBytes = maximumFileBytes + 20 * 1024;
const imageTypes = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);
const defaultMediaDirectory = fileURLToPath(new URL('../public/media/', import.meta.url));
let activeImageChecks = 0;

function hasPngAnimation(data) {
  for (let offset = 8; offset + 12 <= data.length;) {
    const size = data.readUInt32BE(offset);
    const type = data.toString('ascii', offset + 4, offset + 8);
    if (size > data.length - offset - 12) return true;
    if (type === 'acTL') return true;
    if (type === 'IEND') return size !== 0 || offset + 12 !== data.length;
    offset += size + 12;
  }
  return true;
}

async function verifyDecodedRaster(data, declaredType, dimensions) {
  if (activeImageChecks >= 2) throw new RequestError(503, 'Image validation is busy. Try again shortly.');
  activeImageChecks++;
  try {
    if ((declaredType === 'image/png' && hasPngAnimation(data))
        || (declaredType === 'image/jpeg' && (data.at(-2) !== 0xff || data.at(-1) !== 0xd9))
        || (declaredType === 'image/webp' && data.readUInt32LE(4) + 8 !== data.length)) throw new Error('Invalid image container');
    const image = sharp(data, { failOn: 'warning', limitInputPixels: 40_000_000 }).timeout({ seconds: 10 });
    const metadata = await image.metadata();
    const format = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' }[declaredType];
    if (metadata.format !== format || (metadata.pages ?? 1) !== 1
        || metadata.width !== dimensions.width || metadata.height !== dimensions.height) throw new Error('Invalid image format');
    await image.stats();
  } catch {
    throw new RequestError(415, 'The uploaded image could not be decoded as a supported still image.');
  } finally {
    activeImageChecks--;
  }
}

function dimensionsWithinLimit(width, height) {
  return Number.isInteger(width) && Number.isInteger(height)
    && width >= 320 && height >= 180 && width <= 12_000 && height <= 12_000
    && width * height <= 40_000_000;
}

function jpegDimensions(data) {
  if (data.length < 12 || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) return null;
  let offset = 2;
  const scanEnd = Math.min(data.length, 256 * 1024);
  while (offset + 4 < scanEnd) {
    if (data[offset] !== 0xff) { offset++; continue; }
    while (data[offset] === 0xff) offset++;
    const marker = data[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > scanEnd) return null;
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > scanEnd) return null;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 7) return null;
      return { width: data.readUInt16BE(offset + 5), height: data.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  return null;
}

function webpDimensions(data) {
  if (data.length < 30 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP') return null;
  const riffLength = data.readUInt32LE(4) + 8;
  if (riffLength > data.length) return null;
  const chunk = data.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    const flags = data[20];
    if (flags & 0x02) return null;
    return {
      width: 1 + data.readUIntLE(24, 3),
      height: 1 + data.readUIntLE(27, 3),
    };
  }
  if (chunk === 'VP8L' && data[20] === 0x2f) {
    const bits = data.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
  }
  if (chunk === 'VP8 ' && data[23] === 0x9d && data[24] === 0x01 && data[25] === 0x2a) {
    return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

function pngDimensions(data) {
  if (data.length < 24 || !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      || data.readUInt32BE(8) !== 13 || data.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

function verifyRaster(data, declaredType) {
  const extension = imageTypes.get(declaredType);
  if (!extension) throw new RequestError(415, 'Upload a JPEG, PNG, or WebP image.');
  const dimensions = declaredType === 'image/jpeg' ? jpegDimensions(data)
    : declaredType === 'image/png' ? pngDimensions(data) : webpDimensions(data);
  if (!dimensions) throw new RequestError(415, 'The uploaded file is not a supported raster image.');
  if (!dimensionsWithinLimit(dimensions.width, dimensions.height)) {
    throw new RequestError(400, 'Use a cover image at least 320×180 and no larger than 40 megapixels.');
  }
  return { extension, ...dimensions };
}

function multipartParser(request) {
  try {
    return Busboy({
      headers: request.headers,
      preservePath: false,
      limits: { fieldNameSize: 32, fieldSize: 4096, fields: 4, fileSize: maximumFileBytes, files: 1, parts: 5, headerPairs: 24 },
    });
  } catch {
    throw new RequestError(400, 'Send a valid multipart form with one image file.');
  }
}

export async function uploadCoverImage(request, { coverOrigin, mediaDirectory = defaultMediaDirectory, validateTarget }) {
  const contentType = request.headers['content-type'] ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    request.resume();
    throw new RequestError(415, 'Send the image as multipart/form-data.');
  }
  const contentLength = Number(request.headers['content-length'] ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maximumRequestBytes) {
    request.resume();
    throw new RequestError(413, 'The upload must be no larger than 5 MB.');
  }

  await mkdir(mediaDirectory, { recursive: true, mode: 0o755 });
  const temporaryPath = join(mediaDirectory, `.openblog-upload-${randomBytes(16).toString('hex')}.tmp`);
  const parser = multipartParser(request);
  const fields = Object.create(null);
  let totalBytes = 0;
  let fileCount = 0;
  let fileBytes = 0;
  let fileDigest = null;
  let declaredMimeType = '';
  let fileStream = null;
  let uploadedPath = null;
  let failure = null;
  let uploadTask = Promise.resolve();

  const setFailure = (error) => { failure ??= error; };
  const onRequestData = (chunk) => {
    totalBytes += chunk.length;
    if (totalBytes > maximumRequestBytes && !failure) {
      setFailure(new RequestError(413, 'The upload must be no larger than 5 MB.'));
      request.unpipe(parser);
      fileStream?.destroy();
      parser.destroy();
      request.resume();
    }
  };
  request.on('data', onRequestData);

  parser.on('field', (name, value, info) => {
    if (info.nameTruncated || info.valueTruncated || !['slug', 'alt_text', 'cover_alt', 'cover_credit'].includes(name)
        || Object.hasOwn(fields, name)) {
      setFailure(new RequestError(400, 'Provide one slug, one alt-text field, and one image-rights record.'));
      return;
    }
    fields[name] = value;
  });
  parser.on('file', (name, file, info) => {
    fileCount++;
    if (name !== 'file' || fileCount !== 1) {
      setFailure(new RequestError(400, 'Provide exactly one image in the file field.'));
      file.resume();
      return;
    }
    declaredMimeType = info.mimeType;
    if (!imageTypes.has(declaredMimeType)) {
      setFailure(new RequestError(415, 'Upload a JPEG, PNG, or WebP image.'));
      file.resume();
      return;
    }
    fileStream = file;
    const hash = createHash('sha256');
    const meter = new Transform({
      transform(chunk, encoding, callback) {
        fileBytes += chunk.length;
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    uploadTask = pipeline(file, meter, createWriteStream(temporaryPath, { flags: 'wx', mode: 0o600 }))
      .then(() => { fileDigest = hash.digest('hex'); })
      .catch((error) => { setFailure(error instanceof RequestError ? error : new RequestError(400, 'The image upload was interrupted.')); });
    file.on('limit', () => setFailure(new RequestError(413, 'The upload must be no larger than 5 MB.')));
  });
  for (const event of ['fieldsLimit', 'filesLimit', 'partsLimit']) {
    parser.on(event, () => setFailure(new RequestError(400, 'The multipart form has too many fields or files.')));
  }

  try {
    const parsed = new Promise((resolve, reject) => {
      parser.once('close', resolve);
      parser.once('error', reject);
    });
    request.pipe(parser);
    await parsed.catch(() => { setFailure(new RequestError(400, 'The multipart image could not be parsed.')); });
    await uploadTask;
    if (failure) throw failure;
    if (fileCount !== 1 || !fileDigest || !fileBytes || fileStream?.truncated) {
      throw new RequestError(fileStream?.truncated ? 413 : 400, fileStream?.truncated ? 'The upload must be no larger than 5 MB.' : 'Provide one non-empty cover image.');
    }
    if (!Object.hasOwn(fields, 'slug') || (!Object.hasOwn(fields, 'alt_text') && !Object.hasOwn(fields, 'cover_alt'))
        || !Object.hasOwn(fields, 'cover_credit')) {
      throw new RequestError(400, 'Provide the target article slug, alt text, and complete image-rights metadata.');
    }
    const slug = text(fields.slug, 120, 'an article slug', true);
    if (!isSlug(slug)) throw new RequestError(400, 'Provide a valid article slug.');

    const image = await readFile(temporaryPath);
    const details = verifyRaster(image, declaredMimeType);
    await verifyDecodedRaster(image, declaredMimeType, details);
    const digest = fileDigest;
    const filename = `${digest}-cover${details.extension}`;
    const finalPath = join(mediaDirectory, filename);
    const publicUrl = new URL('/media/' + filename, coverOrigin).href;
    const metadata = agentUploadedCoverInput(fields, publicUrl, coverOrigin, digest);
    const target = validateTarget ? await validateTarget(metadata.slug) : 'published';
    if (target !== 'published' && target !== 'draft') throw new RequestError(404, 'Published article or your own draft was not found.');

    await chmod(temporaryPath, 0o644);
    try {
      await link(temporaryPath, finalPath);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await lstat(finalPath).catch(() => null);
      const existingData = existing?.isFile() ? await readFile(finalPath).catch(() => null) : null;
      if (!existingData || createHash('sha256').update(existingData).digest('hex') !== digest) {
        throw new RequestError(409, 'A conflicting file already uses this image address.');
      }
    }
    await unlink(temporaryPath);
    uploadedPath = finalPath;
    return {
      slug: metadata.slug,
      target,
      cover_url: metadata.cover_url,
      cover_alt: metadata.cover_alt,
      cover_credit: metadata.cover_credit,
      size_bytes: fileBytes,
      width: details.width,
      height: details.height,
      uploaded_at: new Date().toISOString(),
    };
  } finally {
    request.off('data', onRequestData);
    if (!uploadedPath) await rm(temporaryPath, { force: true }).catch(() => {});
  }
}

export const coverUploadLimits = Object.freeze({ fileBytes: maximumFileBytes, requestBytes: maximumRequestBytes });
