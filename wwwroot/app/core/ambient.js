export function updateAmbientFromImage(imgUrl) {
  const bg = document.getElementById('ambient-bg');
  const shell = document.getElementById('app');
  if (!bg || !shell) return;

  if (!imgUrl) {
    bg.style.background = 'radial-gradient(ellipse 80% 50% at 50% 0%, rgba(180, 197, 255, 0.08), transparent 70%)';
    document.documentElement.style.setProperty('--bg-canvas', '#0d0f14');
    return;
  }

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = 12;
      c.height = 12;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, 12, 12);
      const data = ctx.getImageData(0, 0, 12, 12).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
      }
      r = Math.round((r / n) * 0.22);
      g = Math.round((g / n) * 0.22);
      b = Math.round((b / n) * 0.22);
      const darkBase = `rgb(${Math.max(10, r)}, ${Math.max(12, g)}, ${Math.max(14, b)})`;
      document.documentElement.style.setProperty('--bg-canvas', darkBase);
      bg.style.background = `radial-gradient(ellipse 90% 55% at 50% 10%, rgba(${Math.min(255, r * 3)}, ${Math.min(255, g * 3)}, ${Math.min(255, b * 3)}, 0.34), transparent 72%)`;
    } catch {
      // Ignore tainted canvas
    }
  };
  img.src = imgUrl;
}
