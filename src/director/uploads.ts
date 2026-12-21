export type Upload = { name: string; type: string; bytes: Uint8Array }
export function checkUploads(files: Upload[]) {
  if (
    files.length > 8 ||
    files.reduce((sum, f) => sum + f.bytes.byteLength, 0) > 20000000 ||
    files.some(
      (f) =>
        !(f.bytes instanceof Uint8Array) ||
        f.name.length > 255 ||
        (f.type.startsWith('image/') &&
          (!/^image\/(png|jpeg|webp|gif)$/.test(f.type) || f.bytes.length > 5000000))
    )
  ) {
    throw new Error('Choose up to 8 files, 20 MB total and 5 MB per image.')
  }
}
