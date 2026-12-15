// A webcam plugged into the printer's computer: while sharing is on, the app window sends one picture every two
// seconds to the local server, which shows the latest one to logged-in devices. Nothing is recorded.
import { create } from 'zustand';
import { analyzeCameraFrame } from './aiGuardian';

let _isPrinting = false;
export function setCameraPrintingState(printing: boolean) { _isPrinting = printing; }

interface CamState { on: boolean; stream: MediaStream | null; devices: MediaDeviceInfo[]; device: string; error: string; sent: number }
export const useCamera = create<CamState>()(() => ({ on: false, stream: null, devices: [], device: localStorage.getItem('mesh-studio:camera') ?? '', error: '', sent: 0 }));

let timer: Worker | null = null;
/** One blob URL for the timer worker's script, reused by every camera start. */
let timerUrl: string | null = null;
let video: HTMLVideoElement | null = null;
let busy = false;

const post = (body: Blob | null) => fetch('/w50/camera', { method: 'POST', headers: { 'X-W50': '1' }, body });

async function shot() {
  if (busy || !video || !video.videoWidth) return;
  busy = true;
  try {
    const w = Math.min(960, video.videoWidth), h = Math.round((w * video.videoHeight) / video.videoWidth);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(video, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.7));
    if (!blob || !useCamera.getState().on) return;
    const res = await post(blob);
    if (res.ok) useCamera.setState((s) => ({ sent: s.sent + 1, error: '' }));
    else useCamera.setState({ error: 'The app did not accept the picture.' });
    void analyzeCameraFrame(video, _isPrinting);
  } catch {
    useCamera.setState({ error: 'The picture could not be sent.' });
  } finally {
    busy = false;
  }
}

export async function startCamera(device = useCamera.getState().device) {
  stopCamera();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This window cannot use a camera.');
    const stream = await navigator.mediaDevices.getUserMedia({ video: device ? { deviceId: { exact: device }, width: { ideal: 1280 } } : { width: { ideal: 1280 } }, audio: false });
    video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    useCamera.setState({ on: true, stream, devices, device, error: '', sent: 0 });
    localStorage.setItem('mesh-studio:camera', device);
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      stopCamera();
      useCamera.setState({ error: 'The camera was disconnected.' });
    });
    // a worker's timer keeps its pace when the window is minimised
    timerUrl ??= URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 2000)'], { type: 'text/javascript' }));
    timer = new Worker(timerUrl);
    timer.onmessage = () => void shot();
    setTimeout(() => void shot(), 400);
  } catch (e) {
    const name = (e as Error).name;
    useCamera.setState({ on: false, error: name === 'NotAllowedError' ? 'Camera access was not allowed.' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'No camera was found. Plug in a webcam and try again.' : (e as Error).message });
  }
}

export function stopCamera() {
  timer?.terminate();
  timer = null;
  useCamera.getState().stream?.getTracks().forEach((t) => t.stop());
  video = null;
  if (useCamera.getState().on) void post(null).catch(() => {});
  useCamera.setState({ on: false, stream: null });
}
