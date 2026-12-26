import { useCallback, useState } from 'react';
import { supabase } from '../lib/supabase';

/** 一覧に出す件数（新しい順） */
export const MAX_CLIENT_ERRORS = 200;

/** 画面で起きたエラーの記録（client_errors）。読めるのはシステム管理者だけ（RLS）。エラーは throw する */
export function useClientErrors() {
    const [errors, setErrors] = useState([]);
    const [loading, setLoading] = useState(false);

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            const { data, error } = await supabase.from('client_errors').select('*')
                .order('last_at', { ascending: false }).limit(MAX_CLIENT_ERRORS);
            if (error) throw error;
            setErrors(data || []);
        } finally {
            setLoading(false);
        }
    }, []);

    return { errors, loading, reload };
}
