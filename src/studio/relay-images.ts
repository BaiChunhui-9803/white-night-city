export function imageBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('The image could not be created.')), 'image/png');
  });
}

export function figureCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('The browser could not prepare the figure.');
  return { canvas, ctx };
}

export async function normalizeRelayImage(file: File) {
  if (!/^image\/(?:png|jpeg|webp)$/.test(file.type) || !file.size || file.size > 8 * 1024 * 1024) {
    throw new Error('Choose a PNG, JPEG, or WebP image up to 8 MB.');
  }
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 4096 / Math.max(image.width, image.height));
    const width = image.width * scale, height = image.height * scale;
    const { canvas, ctx } = figureCanvas(width, height);
    ctx.drawImage(image, 0, 0, width, height);
    return await imageBlob(canvas);
  } finally { image.close(); }
}
