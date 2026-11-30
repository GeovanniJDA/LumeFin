import { useEffect } from 'react';
import { useNotificationPreferencesStore } from '../store/notification-preferences-store';

export function useNotificationPreferences(autoFetch = true) {
  const preferences = useNotificationPreferencesStore((s) => s.preferences);
  const loading = useNotificationPreferencesStore((s) => s.loading);
  const saving = useNotificationPreferencesStore((s) => s.saving);
  const error = useNotificationPreferencesStore((s) => s.error);
  const fetch = useNotificationPreferencesStore((s) => s.fetch);
  const save = useNotificationPreferencesStore((s) => s.save);

  useEffect(() => {
    if (autoFetch) {
      fetch();
    }
  }, [autoFetch, fetch]);

  return {
    preferences,
    loading,
    saving,
    error,
    save,
    refresh: fetch,
  };
}
