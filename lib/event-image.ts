/**
 * Shrinks a picked image in the browser before upload (tickets, 2026-12-10):
 * at most 1600 px on the long side, re-encoded as JPEG. A phone photo is
 * 4-8 MB; the backend accepts 2 MB and keeps the bytes in the database, so
 * the shrinking is what makes an ordinary photo usable at all.
 */
export async function shrinkEventImage(file: File): Promise<{ content_type: string; data_b64: string; preview: string }> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('unsupported_image_type');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('bad_image'));
      i.src = url;
    });
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('bad_image');
    ctx.fillStyle = '#ffffff';            // a transparent PNG must not turn black as JPEG
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    let quality = 0.85;
    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    while (dataUrl.length * 0.75 > 1.8 * 1024 * 1024 && quality > 0.4) {
      quality -= 0.15;
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    }
    return { content_type: 'image/jpeg', data_b64: dataUrl.split(',')[1], preview: dataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}
