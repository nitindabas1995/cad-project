import type { ExtractedBlueprintSpec } from './types';

const STORAGE_KEY = 'helixcad_aero_saved_projects_v1';
const ACTIVE_ID_KEY = 'helixcad_aero_active_part_id_v1';
const MAX_SAVED = 12;

export interface SavedProjectRecord {
  id: string;
  savedAt: string;
  spec: ExtractedBlueprintSpec;
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function loadSavedProjects(): SavedProjectRecord[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedProjectRecord =>
        Boolean(item && typeof item.id === 'string' && item.spec && typeof item.spec.partNumber === 'string'),
    );
  } catch {
    return [];
  }
}

export function saveProjectToVault(spec: ExtractedBlueprintSpec): SavedProjectRecord[] {
  if (!isBrowser()) return [];
  try {
    const current = loadSavedProjects().filter((r) => r.id !== spec.id);
    // Avoid storing gigantic multi-MB base64 images inside localStorage quota if > 600KB
    const compactSpec: ExtractedBlueprintSpec =
      spec.uploadedImageUrl && spec.uploadedImageUrl.length > 600_000 && spec.uploadedImageUrl.startsWith('data:')
        ? { ...spec, uploadedImageUrl: undefined }
        : spec;
    const next: SavedProjectRecord[] = [
      { id: spec.id, savedAt: new Date().toISOString(), spec: compactSpec },
      ...current,
    ].slice(0, MAX_SAVED);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.localStorage.setItem(ACTIVE_ID_KEY, spec.id);
    return next;
  } catch {
    return loadSavedProjects();
  }
}

export function deleteProjectFromVault(id: string): SavedProjectRecord[] {
  if (!isBrowser()) return [];
  try {
    const next = loadSavedProjects().filter((r) => r.id !== id);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

export function loadLastActiveProjectId(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(ACTIVE_ID_KEY);
  } catch {
    return null;
  }
}
