import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const formats = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };
export function within(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}
function validImage(data, extension) {
  if (extension === '.png') return data.length >= 24 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  if (extension === '.jpg' || extension === '.jpeg') return data.length >= 4 && data[0] === 255 && data[1] === 216 && data[2] === 255;
  if (extension === '.gif') return /^GIF8[79]a$/.test(data.subarray(0, 6).toString());
  if (extension === '.webp') return data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP';
  if (extension === '.svg') {
    const text = data.toString('utf8').replace(/^\uFEFF/, '').trimStart().replace(/^<\?xml[\s\S]*?\?>\s*/, '').replace(/^(?:<!--[\s\S]*?-->\s*)*/, '');
    // SVGs are never injected into the app DOM or interpreted on the server.
    // The image endpoint supplies a sandbox CSP, including when downloaded URLs
    // are navigated to directly. External references and scripts cannot run.
    return /^<svg(?:\s|>)/i.test(text) && !/<!DOCTYPE|<!ENTITY/i.test(text);
  }
  return false;
}
export function imageFile(store, image) {
  const validExtension = image.kind === 'file' ? /^\.[a-z0-9]{1,12}$/.test(image.extension) : Object.hasOwn(formats, image.extension);
  if (!/^[a-f0-9-]{36}$/i.test(image.id) || !validExtension) throw new Error('Invalid attachment reference.');
  const root = path.resolve(store.directory, 'images');
  if (fs.existsSync(root) && (fs.lstatSync(root).isSymbolicLink() || path.dirname(fs.realpathSync(root)) !== fs.realpathSync(store.directory))) throw new Error('Image storage has been redirected.');
  const target = path.join(root, `${image.id}${image.extension}`);
  if (!within(root, target)) throw new Error('Invalid image storage path.');
  if (fs.existsSync(target) && (!within(fs.realpathSync(root), fs.realpathSync(target)) || fs.lstatSync(target).isSymbolicLink())) throw new Error('Image storage has been redirected.');
  return target;
}
function prepareUserImage(session, input) {
  const match = typeof input?.url === 'string' && /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.url);
  if (!match || match[2].length > Math.ceil(5 * 1024 * 1024 / 3) * 4) throw new Error('Choose a PNG, JPEG, WebP or GIF image up to 5 MB.');
  const [, mimeType, encoded] = match;
  const extension = mimeType === 'image/jpeg' ? '.jpg' : '.' + mimeType.split('/')[1];
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > 5 * 1024 * 1024 || !validImage(bytes, extension)) throw new Error('The image is invalid or exceeds 5 MB.');
  const image = { id: randomUUID(), sessionId: session.id, name: path.basename(String(input.name || 'Attachment')).slice(0, 200), caption: '', mimeType, extension, bytes: bytes.length, createdAt: new Date().toISOString() };
  return { image, bytes, encoded };
}
function prepareUserFile(session, input) {
  const encoded = input.encoded;
  const limit = 5 * 1024 * 1024;
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(limit / 3) * 4 || encoded.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new Error('Choose files up to 5 MB each.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > limit || bytes.toString('base64') !== encoded) throw new Error('Invalid attachment data or file exceeds 5 MB.');
  const name = Array.from(path.win32.basename(String(input.name || 'Attachment')).replace(/[\x00-\x1f\x7f]/g, '')).slice(0, 200).join('') || 'Attachment';
  const suffix = path.extname(name).toLowerCase();
  const extension = /^\.[a-z0-9]{1,12}$/.test(suffix) ? suffix : '.bin';
  const image = { id: randomUUID(), sessionId: session.id, kind: 'file', name: name.toWellFormed(), mimeType: 'application/octet-stream', extension, bytes: bytes.length, createdAt: new Date().toISOString() };
  return { image, bytes };
}
export function attachUserImages(store, session, inputs) {
  if (!Array.isArray(inputs) || inputs.length > 4) throw new Error('Choose up to four attachments per message.');
  const prepared = inputs.map(input => input?.kind === 'file' ? prepareUserFile(session, input) : prepareUserImage(session, input));
  const written = [];
  if (prepared.length) fs.mkdirSync(path.join(store.directory, 'images'), { recursive: true });
  try {
    for (const { image, bytes } of prepared) {
      const file = imageFile(store, image);
      fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
      written.push(file);
    }
  } catch (error) {
    for (const file of written) fs.rmSync(file, { force: true });
    throw error;
  }
  store.data.images.push(...prepared.map(({ image }) => image));
  return prepared.map(({ image, encoded }) => image.kind === 'file' ? image : { id: image.id, mimeType: image.mimeType, encoded });
}
export function attachUserImage(store, session, input) {
  return attachUserImages(store, session, [input])[0];
}
export function publishImage(store, session, input) {
  if (typeof input.path !== 'string' || !input.path.trim() || input.path.length > 2000) throw new Error('Provide an image path inside this session’s working folder.');
  if (typeof input.caption !== 'undefined' && (typeof input.caption !== 'string' || input.caption.length > 2000)) throw new Error('Image caption must be text of at most 2000 characters.');
  const cwd = fs.realpathSync(session.cwd);
  const requested = path.resolve(cwd, input.path);
  if (!within(cwd, requested)) throw new Error('Images must be inside this session’s working folder.');
  const actual = fs.realpathSync(requested);
  if (!within(cwd, actual)) throw new Error('Images must be inside this session’s working folder; linked external files are not allowed.');
  const extension = path.extname(actual).toLowerCase();
  if (!formats[extension]) throw new Error('Use a PNG, JPEG, WebP, GIF or SVG image.');
  const file = fs.openSync(actual, 'r');
  let bytes;
  try {
    const stat = fs.fstatSync(file);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_IMAGE_BYTES) throw new Error('Image must be a regular file, up to 20 MB.');
    // Bound the read even if another process grows the source file concurrently.
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0, count;
    while (length < buffer.length && (count = fs.readSync(file, buffer, length, buffer.length - length, length)) > 0) length += count;
    if (length !== stat.size) throw new Error('The image changed while being attached. Finish writing it, then retry.');
    bytes = buffer.subarray(0, length);
  } finally { fs.closeSync(file); }
  if (!validImage(bytes, extension)) throw new Error('The file contents do not match a supported image format.');
  const image = { id: randomUUID(), sessionId: session.id, name: path.basename(requested), caption: input.caption?.trim() || '', mimeType: formats[extension], extension, bytes: bytes.length, createdAt: new Date().toISOString() };
  fs.mkdirSync(path.join(store.directory, 'images'), { recursive: true });
  fs.writeFileSync(imageFile(store, image), bytes, { flag: 'wx', mode: 0o600 });
  store.data.images.push(image);
  store.message(session, 'assistant', image.caption, { imageIds: [image.id] });
  if (session.parentId) {
    const parent = store.find('sessions', session.parentId);
    const role = store.find('roles', session.roleId);
    store.message(parent, 'handoff', `${role.name} shared ${image.name}${image.caption ? `\n${image.caption}` : ''}`, { sourceSessionId: session.id, imageIds: [image.id] });
  }
  store.save();
  return image;
}
