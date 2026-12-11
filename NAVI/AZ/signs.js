async function imageUrl(photo) {
  const blob = new Blob([photo.data], { type: photo.mimeType });
  const bitmap = await createImageBitmap(blob);
  let jpeg;
  try {
    const scale = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
    const canvas = new Canvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.87 });
  } finally {
    bitmap.close();
  }
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  const chunks = [];
  for (let start = 0; start < bytes.length; start += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
  }
  return `data:${jpeg.type};base64,${btoa(chunks.join(''))}`;
}

export async function readSigns() {
  const camera = wx.media?.createCameraContext?.();
  if (!camera) throw new Error('当前设备无法拍照');
  if (typeof LanguageModel === 'undefined') throw new Error('当前设备没有可用的图像模型');
  const photo = await camera.takePhoto({ mode: 'telephoto', quality: 'high', enableSystemPreview: false });
  const url = await imageUrl(photo);
  const model = await LanguageModel.create();
  let timeoutId;
  try {
    const deadline = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('招牌识别超时，请重拍')), 12000);
    });
    const result = await Promise.race([model.prompt([{
      role: 'user',
      content: [
        { type: 'text', text: '读取照片中的建筑门牌和店招。仅返回 JSON 字符串数组，每项为一块标牌上清楚可见的名称。保留原文。不猜测，不清楚时返回 []。' },
        { type: 'image_url', image_url: { url } }
      ]
    }]), deadline]);
    const signs = JSON.parse(result.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    if (!Array.isArray(signs)) throw new Error('招牌识别结果无法读取，请重拍');
    return signs.filter(sign => typeof sign === 'string');
  } finally {
    if (timeoutId != null) clearTimeout(timeoutId);
    model.destroy();
  }
}

export function matchSigns(signs, buildings) {
  const normalize = value => value.normalize('NFKC').replace(/\s/g, '').toLowerCase();
  const observed = new Set(signs.map(normalize));
  return buildings.filter(building => (building.sign || building.name)
    && observed.has(normalize(building.sign || building.name)));
}
