export type PreferenceStorage = {
  read: (key: string) => string | null;
  write: (key: string, value: string) => void;
};

// On a file:// origin, touching localStorage throws rather than returning null.
export const browserPreferenceStorage: PreferenceStorage = {
  read(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  write(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // A preference that cannot be persisted still applies for this session.
    }
  },
};

let storage: PreferenceStorage = browserPreferenceStorage;

export function setPreferenceStorage(next: PreferenceStorage): void {
  storage = next;
}

export function preferenceStorage(): PreferenceStorage {
  return storage;
}
