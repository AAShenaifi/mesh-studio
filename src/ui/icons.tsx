import type { SVGProps } from 'react';
import { Ico } from './Ico';

// Back-compat named icons used across the Model / Slice tabs: all drawn by the shared Ico set.
type IconProps = Omit<SVGProps<SVGSVGElement>, 'name' | 'strokeWidth'> & { strokeWidth?: number };
const make = (name: string) => Object.assign((p: IconProps) => <Ico name={name} {...p} />, { isIcon: true });

export const OpenIcon = make('folder');
export const FitIcon = make('fit');
export const CubeIcon = make('cube');
export const GridIcon = make('subdiv');
export const SettingsIcon = make('settings');
export const CloseIcon = make('close');
export const TrashIcon = make('delete');
export const BackIcon = Object.assign((p: IconProps) => <Ico name="chevron" {...p} style={{ transform: 'scaleX(-1)', ...p.style }} />, { isIcon: true });
export const AlertIcon = make('warning');
export const UploadIcon = make('import');
export const UndoIcon = make('undo');
export const RedoIcon = make('redo');
export const MoveIcon = make('move');
export const RotateIcon = make('rotate');
export const ScaleIcon = make('scale');
export const CopyIcon = make('duplicate');
export const EyeIcon = make('eye');
export const EyeOffIcon = make('eyeoff');
export const DownloadIcon = make('export');
export const SaveIcon = make('save');
export const KeyboardIcon = make('keyboard');
export const CameraIcon = make('camera');
