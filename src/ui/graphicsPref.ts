import type { QualityLevel } from '../scene/SceneController';

const STORAGE_KEY = 'upwind.graphicsQuality';

export function loadSavedQuality(): QualityLevel {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'low' ? 'low' : 'high';
  } catch {
    return 'high';
  }
}

export function saveQuality(level: QualityLevel): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, level);
  } catch {
    // Storage can be blocked (private mode); the choice then lasts for this session only
  }
}
