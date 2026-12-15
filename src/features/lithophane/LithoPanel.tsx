import { Button } from '../../ui/primitives';
import { useLithoStore } from './store';

function pickImage() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) useLithoStore.getState().openFor(f, f.name);
  };
  input.click();
}

/** A built-in picture so the maker can be tried without a photo. */
export async function sampleImage(): Promise<Blob> {
  const c = new OffscreenCanvas(480, 360);
  const g = c.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 0, 360);
  sky.addColorStop(0, '#f4f4f4');
  sky.addColorStop(1, '#8a8a8a');
  g.fillStyle = sky;
  g.fillRect(0, 0, 480, 360);
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.arc(340, 110, 55, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#3a3a3a';
  g.beginPath();
  g.moveTo(0, 360); g.lineTo(0, 250); g.lineTo(110, 150); g.lineTo(200, 230); g.lineTo(290, 160); g.lineTo(480, 290); g.lineTo(480, 360);
  g.fill();
  g.fillStyle = '#111';
  g.font = 'bold 44px sans-serif';
  g.fillText('Mesh Studio', 30, 335);
  return c.convertToBlob({ type: 'image/png' });
}

export function LithoPanel() {
  return (
    <div className="flex flex-col gap-2" data-testid="litho-panel">
      <p className="m-0 text-[12.5px] text-muted">
        Photo → lithophane: flat, framed, heart, curved, lamp, globe. You can also paste a picture with Ctrl+V.
      </p>
      <div className="grid grid-cols-2 gap-1.5">
        <Button variant="primary" onClick={pickImage}>Choose a photo…</Button>
        <Button data-testid="litho-sample" onClick={() => void sampleImage().then((b) => useLithoStore.getState().openFor(b, 'sample.png'))}>Try a sample</Button>
      </div>
    </div>
  );
}
