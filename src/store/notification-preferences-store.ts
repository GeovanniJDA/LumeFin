import { create } from 'zustand';
import { supabase, handleSupabaseError } from '../lib/supabase';
import type { NotificationPreferences } from '../types';

interface NotificationPreferencesStore {
  preferences: NotificationPreferences | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  fetch: () => Promise<void>;
  save: (input: { email_due_reminders?: boolean; days_before?: number }) => Promise<void>;
  reset: () => void;
}

export const useNotificationPreferencesStore = create<NotificationPreferencesStore>((set, get) => ({
  preferences: null,
  loading: false,
  saving: false,
  error: null,

  fetch: async () => {
    set({ loading: true, error: null });
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        set({ preferences: null, loading: false });
        return;
      }

      const { data, error } = await supabase
        .from('notification_preferences')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (error) {
        handleSupabaseError(error);
        set({ error: error.message, loading: false });
        return;
      }

      set({ preferences: (data as NotificationPreferences) ?? null, loading: false, error: null });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Erro ao carregar as preferências de lembrete.';
      set({ error: message, loading: false });
    }
  },

  save: async (input) => {
    set({ saving: true, error: null });
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Sessão expirada. Entre novamente.');

      const current = get().preferences;
      const payload = {
        user_id: user.id,
        email_due_reminders: input.email_due_reminders ?? current?.email_due_reminders ?? true,
        days_before: input.days_before ?? current?.days_before ?? 3,
        updated_at: new Date().toISOString(),
      };

      const { data, error } = await supabase
        .from('notification_preferences')
        .upsert(payload, { onConflict: 'user_id' })
        .select()
        .single();

      if (error) {
        handleSupabaseError(error);
        throw new Error(error.message);
      }

      set({ preferences: data as NotificationPreferences, saving: false, error: null });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Erro ao salvar as preferências de lembrete.';
      set({ saving: false, error: message });
      throw new Error(message);
    }
  },

  reset: () => set({ preferences: null, loading: false, saving: false, error: null }),
}));
