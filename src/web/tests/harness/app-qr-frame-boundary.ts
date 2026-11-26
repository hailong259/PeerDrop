export async function testQrFrame(): Promise<ImageData | null> {
  const source = Reflect.get(window, '__PEERDROP_TEST_QR_PNG__');
  if (typeof source !== 'string') return null;
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}
