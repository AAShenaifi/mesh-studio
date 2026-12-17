// Which build this is. The public website (Cloudflare Pages) is the default; the Windows desktop app
// is built with VITE_MESH_TARGET=desktop (build-exe.bat), where a local server on this PC adds printer
// control over the network, the W50 panel, the AI designer and the phone link.

/** True in the browser-only website: no local server, nothing leaves the device. */
export const IS_WEB = import.meta.env.VITE_MESH_TARGET !== 'desktop';

/** True in the iPhone app (MeshStudio-iOS): the website build, served from the phone itself. */
export const IS_IOS_APP = import.meta.env.VITE_MESH_TARGET === 'ios';

/** GitHub release that carries the Windows desktop app. */
export const DESKTOP_RELEASES_URL = 'https://github.com/AAShenaifi/mesh-studio/releases/latest';
/** Direct download of the desktop app from the latest release (the asset keeps this name). */
export const DESKTOP_EXE_URL = 'https://github.com/AAShenaifi/mesh-studio/releases/latest/download/MeshStudio-4.0.exe';

/** One line used wherever the website explains a desktop-only feature. */
export const DESKTOP_ONLY = 'This needs the Mesh Studio desktop app for Windows, which runs a small local server on your PC.';
