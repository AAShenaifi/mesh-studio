import { create } from 'zustand';

/** The last save that failed, shown on every tab and above open dialogs (ui/SaveErrorBanner.tsx). */
export const useSaveError = create<{ message: string | null }>()(() => ({ message: null }));
